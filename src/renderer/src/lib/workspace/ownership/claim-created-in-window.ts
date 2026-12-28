import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type {
  BotWindowClaim,
  WorkspaceWindowClaim
} from '../../../../../shared/window-ownership/window-claims'
import {
  claimWindowItem,
  currentWindowKey,
  isSecondarySidebarWindow,
  isWorkspaceOwnedByThisWindow,
  setWindowOwnershipSnapshot
} from './window-ownership-client'

async function syncOwnershipAfterClaim(
  workspaceKey: string,
  hostId: ExecutionHostId
): Promise<void> {
  if (isWorkspaceOwnedByThisWindow(workspaceKey, hostId)) {
    return
  }
  const getSnapshot = typeof window !== 'undefined' ? window.api?.ownership?.get : undefined
  if (!getSnapshot) {
    return
  }
  try {
    const snapshot = await getSnapshot()
    if (snapshot) {
      setWindowOwnershipSnapshot(snapshot)
    }
  } catch {
    // Snapshot push will still reconcile via ownership:changed.
  }
}

/** Claim a newly created workspace into the current popped-out workspace window so it joins the window. */
export async function claimCreatedWorkspaceInCurrentWindow(ref: {
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
  readonly instanceId?: string
}): Promise<boolean> {
  if (!isSecondarySidebarWindow()) {
    return false
  }
  const claim: WorkspaceWindowClaim = {
    kind: 'workspace',
    hostId: ref.hostId,
    workspaceKey: ref.workspaceKey,
    ...(ref.instanceId ? { instanceId: ref.instanceId } : {})
  }
  // Creator launch flow selects the workspace and opens its startup surface.
  const result = await claimWindowItem(claim, { windowKey: currentWindowKey() }, { select: false })
  if (!result.ok) {
    return false
  }
  await syncOwnershipAfterClaim(ref.workspaceKey, ref.hostId)
  return true
}

/** Claim a newly created bot into the current popped-out bot window so it opens and stays here. */
export async function claimCreatedBotInCurrentWindow(
  bot: Pick<Bot, 'id' | 'hostId' | 'folderWorkspaceId'>
): Promise<boolean> {
  if (!isSecondarySidebarWindow()) {
    return false
  }
  const homeWorkspaceKey = folderWorkspaceKey(bot.folderWorkspaceId)
  const claim: BotWindowClaim = {
    kind: 'bot',
    hostId: bot.hostId,
    homeWorkspaceKey,
    botId: bot.id
  }
  const result = await claimWindowItem(claim, { windowKey: currentWindowKey() }, { select: true })
  if (!result.ok) {
    return false
  }
  await syncOwnershipAfterClaim(homeWorkspaceKey, bot.hostId)
  return true
}

/** Claim a newly created bot group into the current popped-out bot window so it lands here. */
export async function claimCreatedBotGroupInCurrentWindow(
  group: Pick<BotGroup, 'id' | 'hostId' | 'folderWorkspaceId'>
): Promise<boolean> {
  if (!isSecondarySidebarWindow()) {
    return false
  }
  const homeWorkspaceKey = folderWorkspaceKey(group.folderWorkspaceId)
  const claim: BotWindowClaim = {
    kind: 'bot',
    hostId: group.hostId,
    homeWorkspaceKey,
    botId: group.id
  }
  const result = await claimWindowItem(claim, { windowKey: currentWindowKey() }, { select: true })
  if (!result.ok) {
    return false
  }
  await syncOwnershipAfterClaim(homeWorkspaceKey, group.hostId)
  return true
}
