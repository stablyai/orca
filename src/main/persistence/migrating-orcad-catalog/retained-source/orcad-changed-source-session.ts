// The old SSH session of a host whose projects moved, once an older Orca changed it: windows read only the
// projects no move took. The server's windows show the moved ones, and get the texts typed in the older Orca.
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { OrcadMigrationSourceCutover } from '../../../../shared/orcad-migration/orcad-migration-source-cutover'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { filterWorkspaceRows } from '../../../../shared/workspace-session/workspace-session-stranded-partition-adoption'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { RemoteServerDesktopOverlayStore } from '../../../runtime/workspace-layout/remote-server-desktop-overlay-store'
import type { Store } from '../../loading-store/store'
import { listOrcadMigrationCutoverChainForTarget } from '../cutover-journals/orcad-migration-cutover-journal'
import { orcadMigrationCatalogIds } from '../source/catalog/orcad-migration-manifest-export'
import { appUserDataPath } from '../source/catalog/orcad-source-visibility'
import { orcadMigrationDraftsOnServer } from '../source/worktrees/orcad-source-draft-rename'
import { reconcileManagedOrcadSshTargets } from './orcad-retained-source'

type ServerTexts = Pick<RemoteServerDesktopOverlayStore, 'moved'>

function movesOutOfChangedSource(store: Store, targetId: string): OrcadMigrationSourceCutover[] {
  if (!store.getSshTarget?.(targetId)?.orcadFence?.sourceChangedAt) {
    return []
  }
  return listOrcadMigrationCutoverChainForTarget(appUserDataPath(), targetId).filter(
    ({ phase }) => phase === 'destination-committed' || phase === 'source-retired'
  )
}

/** What windows read of a saved session, and the workspaces they are not shown; null when they see it all. */
export function withoutMovedSourceRows(
  store: Store,
  hostId: string | null | undefined,
  session: WorkspaceSessionState
): { session: WorkspaceSessionState; hiddenWorkspaceIds: ReadonlySet<string> } | null {
  const host = parseExecutionHostId(hostId)
  const moves = host?.kind === 'ssh' ? movesOutOfChangedSource(store, host.targetId) : []
  if (moves.length === 0) {
    return null
  }
  const moved = orcadMigrationCatalogIds(moves.map(({ manifest }) => manifest.payload))
  const folders = new Set<string>([...moved.folderWorkspaceIds].map(folderWorkspaceKey))
  const hiddenWorkspaceIds = new Set<string>()
  const shown = filterWorkspaceRows(session, (workspaceId) => {
    const isMoved =
      folders.has(workspaceId) || moved.repositoryIds.has(getRepoIdFromWorktreeId(workspaceId))
    if (isMoved) {
      hiddenWorkspaceIds.add(workspaceId)
    }
    return !isMoved
  })
  return { session: shown, hiddenWorkspaceIds }
}

const readied = new WeakMap<Store, Promise<void>>()

/** Before a window's first read of a run: marks changed hosts, and hands the texts left there to the server's windows. */
export function readyChangedSourceSessions(
  store: Store,
  overlay: ServerTexts | undefined
): Promise<void> {
  let ready = readied.get(store)
  if (!ready) {
    ready = handOverTextsOfChangedSources(store, overlay)
    readied.set(store, ready)
  }
  return ready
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
  for (const { id } of store.getSshTargets()) {
    try {
      for (const { manifest, destinationEnvironmentId } of movesOutOfChangedSource(store, id)) {
        overlay.moved.addFromOlderSession(
          destinationEnvironmentId,
          orcadMigrationDraftsOnServer(
            store.parts.orcadSourceExport.collectOrcadMigrationSourceDrafts(manifest),
            destinationEnvironmentId
          )
        )
      }
    } catch (error) {
      // The texts stay in the old session, so the next start tries again.
      console.warn('[ssh] Could not hand over the texts an older Orca left:', error)
    }
  }
}
