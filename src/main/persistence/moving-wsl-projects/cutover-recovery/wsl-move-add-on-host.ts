/**
 * R38 Add on host: a moved project the replaced distro's host lacks, with no row here, goes back
 * onto the host from its finished move's journaled manifest, under the ids it moved with. Its
 * chats and the host's sessions are keyed by those ids, so they resolve to the re-added project;
 * a fresh id would orphan them. The journal keeps naming it host-owned, as for any moved project
 * the host holds, so the moved-chat record keeps this computer's chats of it.
 */
import { randomUUID } from 'node:crypto'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { OrcadMigrationManifest } from '../../../../shared/orcad-migration/orcad-migration-manifest'
import {
  ORCAD_MIGRATION_MANIFEST_VERSION,
  parseOrcadMigrationManifest
} from '../../../../shared/orcad-migration/orcad-migration-manifest-validation'
import {
  ORCAD_MIGRATION_CATALOG_RUNTIME_CAPABILITY,
  ORCAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY
} from '../../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import {
  WSL_MOVE_CUTOVER_PHASES,
  wslMoveJournalKey,
  type WslMoveCutover
} from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveAddOnHostResult } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { computeOrcadMigrationManifestSha256 } from '../../../orcad/migration/orcad-migration-manifest-digest'
import { resolveDurableOrcadCatalogMutation } from '../../../managed-server/migration/cutover/orcad-catalog-durable-mutation'
import type { WslMoveHost } from '../execution/wsl-move-driver-ports'
import { referencedProjectGroups } from '../manifest-scope/wsl-move-manifest-export'
import { beginWslMoveUndoRun, isWslMoveRunning } from '../orchestration/wsl-move-running-moves'
import { listWslMoveCutoverChain } from './wsl-move-cutover-journal'
import { wslMoveRowKey, wslMoveScopeRefs } from './wsl-move-retained-source'

const COMMITTED_FROM = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')
const UNSIGNED_DIGEST = '0'.repeat(64)

export type WslMoveAddOnHostPorts = {
  /** The user's click: may start the distro. Null when the distro has no host. */
  connectHost: () => Promise<WslMoveHost | null>
  now: () => Date
}

type JournaledRow =
  | { key: string; kind: 'repo'; row: Repo; move: WslMoveCutover }
  | { key: string; kind: 'folder'; row: FolderWorkspace; move: WslMoveCutover }

/** Each asked project's row from the newest finished move that still names it host-owned. */
function journaledRows(
  moves: readonly WslMoveCutover[],
  keys: ReadonlySet<string>
): JournaledRow[] {
  const found = new Map<string, JournaledRow>()
  for (const move of moves.toReversed()) {
    const { repositories, folderWorkspaces } = move.manifest.payload
    for (const ref of wslMoveScopeRefs(move)) {
      const key = wslMoveRowKey(ref)
      if (!keys.has(key) || found.has(key)) {
        continue
      }
      const repo = ref.kind === 'repo' ? repositories.find((row) => row.id === ref.id) : undefined
      const folder =
        ref.kind === 'folder' ? folderWorkspaces.find((row) => row.id === ref.id) : undefined
      if (repo) {
        found.set(key, { key, kind: 'repo', row: repo, move })
      } else if (folder) {
        found.set(key, { key, kind: 'folder', row: folder, move })
      }
    }
  }
  return [...found.values()]
}

/** Signed as the move's own export signs: over the parsed form the host reads back. */
function signedManifest(unsigned: Omit<OrcadMigrationManifest, 'manifestSha256'>) {
  const { manifestSha256: _unsigned, ...normalized } = parseOrcadMigrationManifest({
    ...JSON.parse(JSON.stringify(unsigned)),
    manifestSha256: UNSIGNED_DIGEST
  })
  return { ...normalized, manifestSha256: computeOrcadMigrationManifestSha256(normalized) }
}

function readdManifest(
  host: WslMoveHost,
  newest: WslMoveCutover,
  rows: readonly JournaledRow[],
  heldGroupIds: ReadonlySet<string>,
  now: Date
): OrcadMigrationManifest {
  const repositories = rows.flatMap((entry) => (entry.kind === 'repo' ? [entry.row] : []))
  const folderWorkspaces = rows.flatMap((entry) => (entry.kind === 'folder' ? [entry.row] : []))
  const groups = new Map<string, ProjectGroup>()
  for (const entry of rows) {
    for (const group of referencedProjectGroups(entry.move.manifest.payload.projectGroups, [
      entry.row
    ])) {
      // A group the host has stays as it is there: sending it again could only conflict.
      if (!heldGroupIds.has(group.id) && !groups.has(group.id)) {
        groups.set(group.id, group)
      }
    }
  }
  const { distro, generation } = newest.manifest.source
  return signedManifest({
    version: ORCAD_MIGRATION_MANIFEST_VERSION,
    migrationId: randomUUID(),
    createdAt: now.toISOString(),
    source: {
      kind: 'local-wsl',
      distro,
      // The host checks its own distro's GUID; the moves' GUID is the replaced distro's.
      ...(host.distroGuid ? { distroGuid: host.distroGuid } : {}),
      scopeRepoIds: repositories.map(({ id }) => id),
      scopeFolderWorkspaceIds: folderWorkspaces.map(({ id }) => id),
      generation
    },
    payload: { repositories, projectGroups: [...groups.values()], folderWorkspaces },
    destinationEnvironmentId: host.environmentId
  })
}

/** Stage then commit, as a move does; a stage left behind is aborted so a retry is not blocked. */
async function importOnHost(host: WslMoveHost, manifest: OrcadMigrationManifest): Promise<void> {
  const { catalog } = host
  let staged = false
  try {
    const state = await resolveDurableOrcadCatalogMutation(
      () => catalog.stage(manifest),
      () => catalog.readState(manifest),
      (observed) => observed.state !== 'absent'
    )
    if (state.state === 'committed') {
      return
    }
    staged = true
    const committed = await host.commitWithBlobs(manifest, [])
    if (committed.state !== 'committed' || committed.receipt.migrationId !== manifest.migrationId) {
      throw new Error(`wsl_move_add_on_host_not_committed:${committed.state}`)
    }
  } catch (error) {
    if (staged) {
      await catalog.abort(manifest).catch(() => undefined)
    }
    throw error
  }
}

/**
 * Adds the asked present projects (`kind:id` keys) back on the distro's host under their own ids.
 * `added`: now on the host under their id. `onHostElsewhere`: the host already lists a project at
 * that folder under another id, so it is on the host but its old sessions stay with the moved list.
 */
export async function addWslMovedProjectsOnHost(
  userDataPath: string,
  distro: string,
  keys: readonly string[],
  ports: WslMoveAddOnHostPorts
): Promise<WslMoveAddOnHostResult> {
  if (isWslMoveRunning(distro)) {
    return { outcome: 'failed', reason: 'move-running' }
  }
  const committed = (): WslMoveCutover[] =>
    listWslMoveCutoverChain(userDataPath, wslMoveJournalKey(distro)).filter(
      (move) => WSL_MOVE_CUTOVER_PHASES.indexOf(move.phase) >= COMMITTED_FROM
    )
  const asked = new Set(keys)
  if (journaledRows(committed(), asked).length === 0) {
    return { outcome: 'added', added: [], onHostElsewhere: [] }
  }
  let host: WslMoveHost | null
  try {
    host = await ports.connectHost()
  } catch (error) {
    return { outcome: 'failed', reason: 'host-unreachable', detail: errorDetail(error) }
  }
  if (!host) {
    return { outcome: 'failed', reason: 'host-unreachable' }
  }
  if (
    !host.capabilities.includes(ORCAD_MIGRATION_CATALOG_RUNTIME_CAPABILITY) ||
    !host.capabilities.includes(ORCAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY)
  ) {
    return { outcome: 'failed', reason: 'host-outdated' }
  }
  // Held from here, so no move of the distro starts between the host read and the commit.
  const endRun = beginWslMoveUndoRun(distro)
  try {
    if (isWslMoveRunning(distro)) {
      return { outcome: 'failed', reason: 'move-running' }
    }
    const holding = await host.readHolding()
    // Re-read under the hold: a move may have finished or been dropped since the first read.
    const moves = committed()
    const rows = journaledRows(moves, asked)
    const newest = moves.at(-1)
    if (!newest || rows.length === 0) {
      return { outcome: 'added', added: [], onHostElsewhere: [] }
    }
    const held = new Set([
      ...holding.repoIds.map((id) => wslMoveRowKey({ kind: 'repo', id })),
      ...holding.folderWorkspaceIds.map((id) => wslMoveRowKey({ kind: 'folder', id }))
    ])
    const hostRepoPaths = new Set(
      holding.repos.map(({ path }) => normalizeRuntimePathForComparison(path))
    )
    const onHostElsewhere = rows.filter(
      (entry) =>
        entry.kind === 'repo' &&
        !held.has(entry.key) &&
        hostRepoPaths.has(normalizeRuntimePathForComparison(entry.row.path))
    )
    const elsewhere = new Set(onHostElsewhere.map(({ key }) => key))
    const toImport = rows.filter((entry) => !held.has(entry.key) && !elsewhere.has(entry.key))
    if (toImport.length > 0) {
      await importOnHost(
        host,
        readdManifest(host, newest, toImport, new Set(holding.projectGroupIds ?? []), ports.now())
      )
    }
    return {
      outcome: 'added',
      added: rows.filter((entry) => !elsewhere.has(entry.key)).map(({ key }) => key),
      onHostElsewhere: [...elsewhere]
    }
  } catch (error) {
    return { outcome: 'failed', reason: 'failed', detail: errorDetail(error) }
  } finally {
    endRun()
  }
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
