import type { HostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { WorkspaceBotOwner } from '../../../../shared/worktree/types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RequestedWorktreeMetadata } from './requested-worktree-metadata'

/** The bot whose home `folder` is; undefined when it is no live bot's home. */
export function botOwnerUnderFolder(
  store: RuntimeStore,
  target: HostWorktreeTarget,
  folder: FolderWorkspace,
  installationId: string
): WorkspaceBotOwner | undefined {
  if (folder.isArchived || store.getSettings().botsEnabled === false) {
    return undefined
  }
  const bot = store.getBots?.().find((entry) => entry.folderWorkspaceId === folder.id)
  return bot && ownerUnderBotHome(store, target, { installationId, botId: bot.id })
}

/** A paired computer's bot: a move under its home, or `bots.takeOver` naming the chat that took it. */
export function pairedBotOwner(
  store: RuntimeStore,
  target: HostWorktreeTarget,
  handedOver: WorkspaceBotOwner,
  lineage: RequestedWorktreeMetadata['lineage']
): WorkspaceBotOwner {
  if (lineage?.crossStoreParent) {
    return ownerUnderBotHome(store, target, handedOver)
  }
  const { placement: _placement, released: _released, ...stamp } = handedOver
  return { ...stamp, how: 'handed-over' }
}

/** A workspace already that bot's keeps how it began and its chat. */
function ownerUnderBotHome(
  store: RuntimeStore,
  target: HostWorktreeTarget,
  { installationId, botId }: Pick<WorkspaceBotOwner, 'installationId' | 'botId'>
): WorkspaceBotOwner {
  const meta =
    store.getWorktreeMetaForHost?.(target.id, target.hostId) ?? store.getWorktreeMeta(target.id)
  const current = meta?.botOwner
  if (current && current.installationId === installationId && current.botId === botId) {
    const { placement: _placement, released: _released, ...kept } = current
    return kept
  }
  return { installationId, botId, how: 'handed-over' }
}
