// Updates durable `botOwner` stamps on workspaces when their owning bot is deleted.
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { WorkspaceBotOwner } from '../../../../shared/worktree/types'
import { getCanonicalUserDataPath } from '../../../persistence/loading-store/user-data-path'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { knownHostInstallationId } from '../../hosts/platform-probe/host-descriptor'

export type ReleaseBotHomeOwnersInput = {
  store: RuntimeStore
  homeInstallationId?: string
  botId?: string
  /** True when invoked from a paired server RPC; refuses falling back to this host's own installationId. */
  remote?: boolean
  ownInstallationId?: string
}

function releasedOwner(owner: WorkspaceBotOwner): WorkspaceBotOwner | undefined {
  return owner.how === 'handed-over'
    ? undefined
    : owner.released
      ? owner
      : { ...owner, released: true }
}

/** Clears `handed-over` stamps and marks `created` stamps `released: true` for a deleted bot in one pass. */
export function releaseBotHomeOwners(input: ReleaseBotHomeOwnersInput): WorkspaceKey[] {
  const { store, homeInstallationId, botId, remote } = input
  // Legacy callers without botId, or remote callers without installationId, stay lineage-only.
  if (!botId || (remote && !homeInstallationId)) {
    return []
  }
  const targetInstall = remote
    ? homeInstallationId
    : (homeInstallationId ??
      input.ownInstallationId ??
      knownHostInstallationId(getCanonicalUserDataPath()))
  const matches = (owner: WorkspaceBotOwner | undefined): owner is WorkspaceBotOwner =>
    owner !== undefined &&
    owner.botId === botId &&
    (targetInstall === undefined || owner.installationId === targetInstall)

  const touched: WorkspaceKey[] = []
  for (const folder of store.getFolderWorkspaces?.() ?? []) {
    if (!matches(folder.botOwner)) {
      continue
    }
    const next = releasedOwner(folder.botOwner)
    if (next !== folder.botOwner) {
      store.updateFolderWorkspace?.(folder.id, { botOwner: next })
      touched.push(folderWorkspaceKey(folder.id))
    }
  }

  const entries = store.listAllWorktreeMetaEntries
    ? store.listAllWorktreeMetaEntries()
    : Object.entries(store.getAllWorktreeMeta?.() ?? {}).map(([worktreeId, meta]) => ({
        worktreeId,
        hostId: meta.hostId ?? LOCAL_EXECUTION_HOST_ID,
        meta
      }))
  for (const { worktreeId, hostId, meta } of entries) {
    if (!matches(meta?.botOwner)) {
      continue
    }
    const next = releasedOwner(meta.botOwner)
    if (next !== meta.botOwner) {
      store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId }), {
        ...(meta.instanceId ? { instanceId: meta.instanceId } : {}),
        botOwner: next
      })
      touched.push(worktreeWorkspaceKey(worktreeId))
    }
  }
  return touched
}
