// Updates durable `botOwner` stamps on workspaces when their owning bot is deleted.
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { WorkspaceBotOwner } from '../../../../shared/worktree/types'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { getCanonicalUserDataPath } from '../../../persistence/loading-store/user-data-path'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { knownHostInstallationId } from '../../hosts/platform-probe/host-descriptor'

export type ReleaseBotHomeOwnersInput = {
  store: RuntimeStore
  releasedLineageKeys: ReadonlySet<string>
  homeInstallationId?: string
  botId?: string
  ownInstallationId?: string
}

function nextOwner(owner: WorkspaceBotOwner): { changed: boolean; next?: WorkspaceBotOwner } {
  if (owner.how === 'handed-over') {
    return { changed: true, next: undefined }
  }
  return owner.released ? { changed: false } : { changed: true, next: { ...owner, released: true } }
}

/** Clears `handed-over` stamps and marks `created` stamps `released: true` for a deleted bot. */
export function releaseBotHomeOwners(input: ReleaseBotHomeOwnersInput): WorkspaceKey[] {
  const { store, releasedLineageKeys, homeInstallationId, botId } = input
  const targetInstall =
    homeInstallationId ??
    input.ownInstallationId ??
    knownHostInstallationId(getCanonicalUserDataPath())
  const matches = (
    owner: WorkspaceBotOwner | undefined,
    key: WorkspaceKey
  ): owner is WorkspaceBotOwner =>
    owner !== undefined &&
    (targetInstall === undefined || owner.installationId === targetInstall) &&
    (botId !== undefined ? owner.botId === botId : releasedLineageKeys.has(key))

  const touched: WorkspaceKey[] = []
  for (const folder of store.getFolderWorkspaces?.() ?? []) {
    const key = folderWorkspaceKey(folder.id)
    if (!matches(folder.botOwner, key)) {
      continue
    }
    const update = nextOwner(folder.botOwner)
    if (update.changed) {
      store.updateFolderWorkspace?.(folder.id, { botOwner: update.next })
      touched.push(key)
    }
  }

  const hostIds = new Set<ExecutionHostId>([
    LOCAL_EXECUTION_HOST_ID,
    ...(store.getRepos?.() ?? []).map(getRepoExecutionHostId),
    ...Object.values(store.getAllWorktreeMeta?.() ?? []).flatMap((m) =>
      m?.hostId ? [m.hostId] : []
    )
  ])
  const seen = new Set<string>()
  for (const hostId of hostIds) {
    for (const [worktreeId, meta] of Object.entries(readAllWorktreeMetaForHost(store, hostId))) {
      const key = worktreeWorkspaceKey(worktreeId)
      const resolvedHost = meta?.hostId ?? hostId
      const dedupeKey = `${resolvedHost}\0${worktreeId}`
      if (!matches(meta?.botOwner, key) || seen.has(dedupeKey)) {
        continue
      }
      seen.add(dedupeKey)
      const update = nextOwner(meta.botOwner)
      if (update.changed) {
        store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: resolvedHost }), {
          ...(meta.instanceId ? { instanceId: meta.instanceId } : {}),
          botOwner: update.next
        })
        touched.push(key)
      }
    }
  }
  return touched
}
