// The old SSH session of a host whose projects moved, once an older Orca changed it: windows read only the
// projects no move took. The server's windows show the moved ones, and get the texts typed in the older Orca,
// also when it changed nothing else.
import { toSshExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { OrcadMigrationSourceCutover } from '../../../../shared/orcad-migration/orcad-migration-source-cutover'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { filterWorkspaceRows } from '../../../../shared/workspace-session/workspace-session-stranded-partition-adoption'
import type { RemoteServerDesktopOverlayStore } from '../../../runtime/workspace-layout/remote-server-desktop-overlay-store'
import type { Store } from '../../loading-store/store'
import { appUserDataPath } from '../source/catalog/orcad-source-visibility'
import {
  createOrcadMigrationSourceScope,
  orcadMigrationOwnerMatchesScope,
  orcadMigrationPartitionScope
} from '../source/catalog/orcad-source-scope'
import { orcadMigrationDraftsOnServer } from '../source/worktrees/orcad-source-draft-rename'
import { committedMovesOutOf, workspacesMovedOutOf } from './orcad-moved-source-workspaces'
import { reconcileManagedOrcadSshTargets } from './orcad-retained-source'

type ServerTexts = Pick<RemoteServerDesktopOverlayStore, 'moved'>

type WindowSaves = {
  runtimeRehydration?: {
    setHiddenWorkspaces: (hostId: string | null | undefined, ids: ReadonlySet<string>) => void
  }
}

/** What windows read of a saved session; `windows` lets them save it although rows are missing. */
export function withoutMovedSourceRows(
  store: Store,
  hostId: string | null | undefined,
  session: WorkspaceSessionState,
  windows: WindowSaves | undefined
): WorkspaceSessionState {
  const moved = workspacesMovedOutOf(store, hostId)
  if (!moved) {
    return session
  }
  const hidden = new Set<string>()
  const shown = filterWorkspaceRows(session, (workspaceId) => {
    if (moved.has(workspaceId)) {
      hidden.add(workspaceId)
    }
    return !moved.has(workspaceId)
  })
  windows?.runtimeRehydration?.setHiddenWorkspaces(hostId, hidden)
  return shown
}

const readied = new WeakMap<Store, Promise<void>>()

/** Before a window's first read of a run: marks changed hosts, and hands the texts left there to the server's windows. */
export async function readyChangedSourceSessions(
  store: Store,
  partitions: { ready: () => Promise<unknown>; overlay: ServerTexts } | undefined
): Promise<void> {
  await partitions?.ready()
  let ready = readied.get(store)
  if (!ready) {
    ready = handOverTextsOfChangedSources(store, partitions?.overlay)
    readied.set(store, ready)
  }
  await ready
}

/** Once a project moved, only an older Orca still opens it in the old session. */
function wasOpenedSince(
  store: Store,
  targetId: string,
  { manifest, updatedAt }: OrcadMigrationSourceCutover
): boolean {
  const hostId = toSshExecutionHostId(targetId)
  const scope = orcadMigrationPartitionScope(
    createOrcadMigrationSourceScope({
      source: manifest.source,
      catalog: manifest.payload,
      repos: store.getRepos()
    }),
    hostId
  )
  const movedAt = Date.parse(updatedAt)
  return Object.entries(store.getWorkspaceSession(hostId).lastVisitedAtByWorktreeId ?? {}).some(
    ([key, visitedAt]) => visitedAt > movedAt && orcadMigrationOwnerMatchesScope(key, scope)
  )
}

async function handOverTextsOfChangedSources(
  store: Store,
  overlay: ServerTexts | undefined
): Promise<void> {
  if (!overlay || !store.getSshTargets?.().length) {
    return
  }
  try {
    await reconcileManagedOrcadSshTargets(appUserDataPath(), store)
  } catch (error) {
    console.warn('[ssh] Could not check for hosts an older Orca changed:', error)
  }
  for (const { id, orcadFence } of store.getSshTargets()) {
    try {
      for (const move of orcadFence ? committedMovesOutOf(id) : []) {
        const { manifest, migrationId, destinationEnvironmentId } = move
        overlay.moved.addFromOlderSession(destinationEnvironmentId, {
          migrationId,
          drafts: orcadMigrationDraftsOnServer(
            store.parts.orcadSourceExport.collectOrcadMigrationSourceDrafts(manifest),
            destinationEnvironmentId
          ),
          wasUsed: orcadFence?.sourceChangedAt !== undefined || wasOpenedSince(store, id, move)
        })
      }
    } catch (error) {
      // The texts stay in the old session, so the next start tries again.
      console.warn('[ssh] Could not hand over the texts an older Orca left:', error)
    }
  }
}
