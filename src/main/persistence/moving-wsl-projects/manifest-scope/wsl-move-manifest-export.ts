/**
 * The signed manifest a local WSL move carries into the distro's orcad (mover design, section 2).
 *
 * Reads only. The same dormant-state collectors the SSH conversion uses, through a local-WSL scope,
 * then the UNC→Linux rewrite. Anything those collectors cannot carry comes back as a blocker: a move
 * refuses instead of dropping a row. Deterministic for one store state and request, so the driver can
 * re-export under the fence and compare digests.
 */
import type { StorePartsPick } from '../../loading-store/store-parts'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { resolveFolderWorkspaceHost } from '#shared/folder-workspaces/folder-workspace-execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type {
  OrcadMigrationCatalogPayload,
  OrcadMigrationLocalWslManifestSource,
  OrcadMigrationManifest
} from '#shared/orcad-migration/orcad-migration-manifest'
import {
  ORCAD_MIGRATION_MANIFEST_VERSION,
  parseOrcadMigrationManifest
} from '#shared/orcad-migration/orcad-migration-manifest-validation'
import { withoutOrcadRetainedMarker } from '#shared/remote-runtime/orcad-lifecycle/orcad-retained-marker'
import type { WslMoveExportReason } from '#shared/wsl-move/wsl-move-export-reason'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { Repo } from '#shared/repository/repo-types'
import { computeOrcadMigrationManifestSha256 } from '../../../orcad/migration/orcad-migration-manifest-digest'
import { hasDormantState } from '../../migrating-orcad-catalog/source/dormancy/orcad-migration-dormant-state'
import {
  rewriteOrcadMigrationPayloadPaths,
  rewriteOrcadMigrationWorktreeId
} from '../../migrating-orcad-catalog/path-rewrite/orcad-migration-path-rewrite'
import type { Store } from '../../loading-store/store'
import type { OrcadMigrationScrollbackDigests } from '../../migrating-orcad-catalog/source/scrollback/orcad-source-scrollback-state'
import { compareKeys } from '../../migrating-orcad-catalog/source/catalog/orcad-source-key-order'
import {
  wslMoveSourcePathToLinux,
  type WslMappedDrive,
  type WslMoveDriveFolder
} from '#shared/wsl-move/wsl-mapped-drive-paths'
import { differingPaths } from './wsl-move-manifest-difference'
import { withOneEntryPerOpenFile } from './wsl-move-open-file-entries'
import { createUncToLinuxPathRewriter } from './wsl-move-path-rewriter'
import { withoutWindowsWorktreeLocation } from '#shared/wsl-move/wsl-move-worktree-location'
import { foldWslMoveWorktreeSpellings } from './wsl-move-worktree-spellings'
import { scopedWslMoveWorktreeIds } from './wsl-move-scoped-worktree-ids'
import { isWslMoveWorktreeAt, withoutWslMoveWorkspacesAt } from './wsl-move-unmoved-workspaces'
import { withoutWindowsShellChoices } from '../desktop-state/wsl-move-windows-shell-choices'
import {
  withoutChatTabs,
  withoutDesktopFocus,
  withoutPtyBindings
} from '../terminal-state/wsl-move-session-rewrite'
import { wslMoveChatCount } from './wsl-move-scope-counts'
import type { WslMoveStayingFolder } from './wsl-move-drive-workspaces'
import { withWslMoveWorktreeVisibility } from './wsl-move-worktree-visibility'
import { parsedWithinWslMoveLimit, wslMoveRunHistoryTooLarge } from './wsl-move-manifest-budget'
import { withOrcadMigrationAutomationRunHistory } from '#shared/orcad-migration/orcad-migration-automation-run-history'
import {
  moveAutomationRunsToBlob,
  type OrcadMigrationExportedBlob
} from '../../migrating-orcad-catalog/source/automations/orcad-automation-run-history-export'

export type WslMoveManifestExportRequest = {
  migrationId: string
  now: () => Date
  distro: string
  /** The host record's registry id, when known. */
  distroGuid?: string
  /** The `wsl:<distro>` environment id. */
  destinationEnvironmentId: string
  /** planWslMove's plan.generation. */
  generation: number
  /** plan.repoIds: the exact scope. */
  repoIds: readonly string[]
  folderWorkspaceIds: readonly string[]
  /** Groups the host already has; they stay out of the manifest. */
  hostProjectGroupIds?: readonly string[]
  /** Slept panes' daemon history: their only copy of the scrollback. */
  daemonHistoryLeaf?: (tabId: string, leafId: string) => boolean
  /** Only for the exports of one check, never one that is journaled or sent. */
  scrollbackDigests?: OrcadMigrationScrollbackDigests
  /** The plan's drives mapped into the distro; their paths export as the share's. */
  mappedDrives?: readonly WslMappedDrive[]
  /** The moving workspaces on a Windows drive. */
  driveFolders?: readonly WslMoveDriveFolder[]
  /** The host takes finished automation runs as a blob; else they stay inline. */
  runHistoryAsBlob?: boolean
  /** Workspace folders the host doesn't list; their rows stay here. */
  unmovedPaths?: readonly string[]
  stayingFolders?: readonly WslMoveStayingFolder[]
}

export type WslMoveManifestExport = {
  /** Signed; its source scope is exactly the request's, its paths rewritten to the distro's. */
  manifest: OrcadMigrationManifest
  /** The finished automation runs whose digest the manifest signs; absent when they are inline. */
  runHistory?: OrcadMigrationExportedBlob
  /** User-facing reasons for state the manifest cannot carry. Non-empty: the driver refuses. */
  blockers: string[]
  /** With `blockers`, for telemetry. */
  blockedBy?: WslMoveExportReason
  /** Unfinished runs whose automations move once they end: the move waits on them, never parks. */
  inFlightAutomationRunIds: string[]
  /** Native chats of the scope, whose records stay on this computer. */
  chatCount: number
  /** What the Sleep relay takes: every worktree id and `folder:<id>` key in scope (UNC form). */
  workspaceIds: string[]
  /** The same workspaces as pty session ids mint them: worktree ids and `folder:<id>` keys. */
  workspaceKeys: string[]
  /** For shell-history blobs: each UNC worktree id and the Linux one the host holds. */
  worktrees: { sourceWorktreeId: string; destinationWorktreeId: string }[]
  /** Moved disabled (the wire carries no enabled automation); re-enable on the host after commit. */
  automationsToReenable: string[]
  /** The mapped drive letters the export's paths named: the only ones the move journals. */
  mappedDriveLetters?: string[]
}

/** The plan names a project or folder that is no longer a local row of this distro. */
export class WslMoveScopeChangedError extends Error {
  constructor(readonly missingIds: readonly string[]) {
    super('Some projects in this move changed since it was planned. Review the move again.')
    this.name = 'WslMoveScopeChangedError'
  }
}

const UNSIGNED_DIGEST = '0'.repeat(64)

type WslMoveManifestExportStore = Pick<
  Store,
  'getRepos' | 'getSettings' | 'getFolderWorkspaces' | 'getProjectGroups'
> &
  StorePartsPick<{ orcadSourceExport: 'inspectOrcadMigrationSourceDormantState' }>

const DORMANT_KIND_WORDS: Record<string, string> = {
  'worktree-metadata': 'saved workspace details',
  'worktree-lineage': 'workspace history',
  'workspace-lineage': 'workspace history',
  'workspace-session': 'saved tabs and panes',
  automation: 'automations',
  'automation-run': 'automation run history',
  'sparse-preset': 'sparse checkout presets',
  'retired-worktree-name': 'retired workspace names',
  'mobile-tab-selection': 'phone tab selections',
  'ui-routing': 'sidebar settings',
  'saved-port-forward': 'saved port forwards'
}

export function exportWslMoveManifest(
  store: WslMoveManifestExportStore,
  request: WslMoveManifestExportRequest
): WslMoveManifestExport {
  const blockers: string[] = []
  const missing: string[] = []
  // The retained mark is this desktop's record; the host must never receive it.
  const repos = pickLocalRows(store.getRepos(), request.repoIds, isLocalRepo, (id) =>
    missing.push(id)
  ).map((repo) =>
    withoutWindowsWorktreeLocation(
      withoutOrcadRetainedMarker(repo),
      request.distro,
      request.mappedDrives
    )
  )
  const allGroups = store.getProjectGroups()
  const allFolders = store.getFolderWorkspaces()
  const folderWorkspaces = pickLocalRows(
    allFolders,
    request.folderWorkspaceIds,
    (workspace) =>
      resolveFolderWorkspaceHost(
        { repos: store.getRepos(), projectGroups: allGroups, folderWorkspaces: [workspace] },
        workspace.id
      ).kind === 'local',
    (id) => missing.push(id)
  ).map(withoutOrcadRetainedMarker)
  // The signed scope must name exactly the rows it carries: a stale plan is replanned, not signed.
  if (missing.length > 0) {
    throw new WslMoveScopeChangedError(missing)
  }
  const catalog: OrcadMigrationCatalogPayload = {
    repositories: repos,
    projectGroups: referencedGroups(
      allGroups,
      [...repos, ...folderWorkspaces],
      new Set(request.hostProjectGroupIds)
    ),
    folderWorkspaces
  }
  const source: OrcadMigrationLocalWslManifestSource = {
    kind: 'local-wsl',
    distro: request.distro,
    ...(request.distroGuid ? { distroGuid: request.distroGuid } : {}),
    scopeRepoIds: [...request.repoIds],
    scopeFolderWorkspaceIds: [...request.folderWorkspaceIds],
    generation: request.generation
  }
  let foldedIds: string[] = []
  const usedLetters = new Set<string>()
  const onMappedDrive = (letter: string): void => void usedLetters.add(letter)
  const inspection = store.parts.orcadSourceExport.inspectOrcadMigrationSourceDormantState(
    source,
    catalog,
    request.destinationEnvironmentId,
    { daemonHistoryLeaf: request.daemonHistoryLeaf, digests: request.scrollbackDigests },
    (state) => {
      const view = foldWslMoveWorktreeSpellings(state, request, onMappedDrive)
      foldedIds = view.folded
      return view
    }
  )
  blockers.push(...inspection.blockedSessionItems, ...inspection.leftBehindItems)
  const tabsBlocked = blockers.length > 0
  const inFlight = inspection.inFlightAutomations
  const counts = {
    ...inspection.blockedCounts,
    automation: inspection.blockedCounts.automation - inFlight.automations,
    'automation-run': inspection.blockedCounts['automation-run'] - inFlight.runs
  }
  for (const [kind, count] of Object.entries(counts)) {
    if (count > 0 && kind !== 'workspace-session') {
      blockers.push(
        `${count} ${DORMANT_KIND_WORDS[kind] ?? kind} can't move with this project yet.`
      )
    }
  }
  const unmoved = new Set(request.unmovedPaths)
  catalog.repositories = withWslMoveWorktreeVisibility(
    repos,
    store.getSettings(),
    {
      worktreeMeta: inspection.payload.worktreeMeta,
      workspaceSession: withoutWslMoveWorkspacesAt(inspection.payload, unmoved).workspaceSession
    },
    request.stayingFolders
  )
  // Desktop PTY ids name no host terminal: a moved pane bound to one never reads its history.
  // Chats stay here with their records, so a tab for one on the host could never open.
  const workspaceSession =
    inspection.payload.workspaceSession &&
    withoutDesktopFocus(
      withoutWindowsShellChoices(
        withoutChatTabs(withoutPtyBindings(inspection.payload.workspaceSession))
      )
    )
  const dormantState = workspaceSession
    ? { ...inspection.payload, workspaceSession }
    : inspection.payload
  const movingState = withoutWslMoveWorkspacesAt(dormantState, unmoved)
  const rewriter = createUncToLinuxPathRewriter(
    request.distro,
    [...(request.mappedDrives ?? []), ...(request.driveFolders ?? [])],
    { onMappedDrive, unmovedPaths: request.unmovedPaths }
  )
  const exportedPayload = withOneEntryPerOpenFile(
    rewriteOrcadMigrationPayloadPaths(
      { ...catalog, ...(hasDormantState(movingState) ? { dormantState: movingState } : {}) },
      rewriter
    )
  )
  const { payload, runHistory } = request.runHistoryAsBlob
    ? moveAutomationRunsToBlob(exportedPayload, wslMoveRunHistoryTooLarge)
    : { payload: exportedPayload, runHistory: null }
  // Sign what the journal and the host read back: the parsed form (the parser keeps only the fields
  // it knows, so a session field it drops would break the digest) of the JSON (an in-memory value
  // with toJSON serializes differently), never the live objects.
  const unsigned: Omit<OrcadMigrationManifest, 'manifestSha256'> = JSON.parse(
    JSON.stringify({
      version: ORCAD_MIGRATION_MANIFEST_VERSION,
      migrationId: request.migrationId,
      createdAt: request.now().toISOString(),
      source,
      payload,
      destinationEnvironmentId: request.destinationEnvironmentId
    })
  )
  const { manifestSha256: _unsigned, ...normalized } = parsedWithinWslMoveLimit(
    () => parseOrcadMigrationManifest({ ...unsigned, manifestSha256: UNSIGNED_DIGEST }),
    payload
  )
  if (runHistory) {
    // Refuse here what the host's commit would refuse, while no terminal is paused.
    withOrcadMigrationAutomationRunHistory(normalized, runHistory.bytes.toString('utf8'))
  }
  const manifestSha256 = computeOrcadMigrationManifestSha256(normalized)
  if (manifestSha256 !== computeOrcadMigrationManifestSha256(unsigned)) {
    // Not refused (the parsed form is what moves), but a field the parser drops does not move.
    console.warn(
      '[wsl-move] The manifest parser dropped fields of the exported state:',
      differingPaths(unsigned, normalized).join(', ')
    )
  }
  const manifest: OrcadMigrationManifest = { ...normalized, manifestSha256 }
  const worktreeIds = scopedWslMoveWorktreeIds(
    repos,
    { ...catalog, dormantState: inspection.payload },
    foldedIds
  )
  const workspaceKeys = [
    ...worktreeIds,
    ...folderWorkspaces.map((workspace) => `folder:${workspace.id}`).sort(compareKeys)
  ]
  return {
    manifest,
    ...(runHistory ? { runHistory } : {}),
    blockers,
    ...(blockers.length > 0
      ? { blockedBy: tabsBlocked ? ('saved_tabs_blocked' as const) : ('unsupported_rows' as const) }
      : {}),
    inFlightAutomationRunIds: inFlight.runIds,
    chatCount: wslMoveChatCount(inspection.payload.workspaceSession),
    workspaceIds: workspaceKeys,
    workspaceKeys,
    worktrees: worktreeIds
      .filter((id) => !isWslMoveWorktreeAt(id, unmoved))
      .map((sourceWorktreeId) => ({
        sourceWorktreeId,
        destinationWorktreeId: rewriteOrcadMigrationWorktreeId(sourceWorktreeId, rewriter)
      })),
    automationsToReenable: inspection.automationsEnabledAtSource,
    mappedDriveLetters: [...usedLetters].sort()
  }

  function isLocalRepo(repo: Repo): boolean {
    return (
      getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
      wslMoveSourcePathToLinux(repo.path, request.distro, request.mappedDrives) !== null
    )
  }
}

/** The scope's own rows, in store order; another host's row of the same id is never taken. */
function pickLocalRows<T extends { id: string }>(
  rows: readonly T[],
  ids: readonly string[],
  isLocal: (row: T) => boolean,
  onMissing: (id: string) => void
): T[] {
  const wanted = new Set(ids)
  const picked = rows.filter((row) => wanted.has(row.id) && isLocal(row))
  const found = new Set(picked.map((row) => row.id))
  for (const id of ids) {
    if (!found.has(id)) {
      onMissing(id)
    }
  }
  return picked.map((row) => structuredClone(row))
}

/** Groups the moved rows sit in, with their ancestors, up to the first the host has; copied, so rows left here keep theirs. */
function referencedGroups(
  groups: readonly ProjectGroup[],
  rows: readonly (Pick<Repo, 'projectGroupId'> | Pick<FolderWorkspace, 'projectGroupId'>)[],
  onHost: ReadonlySet<string>
): ProjectGroup[] {
  const byId = new Map(groups.map((group) => [group.id, group]))
  const taken = new Set<string>()
  for (const row of rows) {
    let id: string | null | undefined = row.projectGroupId
    while (id && !taken.has(id) && !onHost.has(id) && byId.has(id)) {
      taken.add(id)
      id = byId.get(id)?.parentGroupId
    }
  }
  return groups.filter((group) => taken.has(group.id)).map((group) => structuredClone(group))
}
