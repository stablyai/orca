import { SessionTabPhonePickParams } from '#shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { isPersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { worktreeIdsEqual } from '#shared/worktree/id'
import { isTeammateViewDevice } from '../../../../bots/team-share/teammate-view-caller'
import { defineMethod } from '../../core'

export const SESSION_TAB_PHONE_PICK_METHOD = defineMethod({
  name: 'session.tabs.phonePick',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: SessionTabPhonePickParams,
  handler: async (
    params,
    { runtime, pairedDeviceId, clientKind, callerScope }
  ): Promise<RpcResultByMethod['session.tabs.phonePick']> => {
    if (
      callerScope?.kind === 'bot-share' ||
      clientKind === 'mobile' ||
      (pairedDeviceId && isTeammateViewDevice(pairedDeviceId))
    ) {
      return null
    }
    let worktreeId: string | null = null
    try {
      worktreeId =
        runtime.parts.catalog.getExplicitSessionWorktreeIdSelector(params.worktree) ??
        (await runtime.parts.catalog.resolveWorkspaceSelector(params.worktree)).id
    } catch {
      return null
    }
    if (!worktreeId || isPersonWorkspaceKey(worktreeId)) {
      return null
    }
    const bots = runtime.parts.host.store?.getBots() ?? []
    const isBotHome = bots.some((bot) =>
      worktreeIdsEqual(folderWorkspaceKey(bot.folderWorkspaceId), worktreeId)
    )
    if (!isBotHome) {
      return null
    }
    const snapshots = runtime.parts.tabs.mobileSessionTabsByWorktree
    let snapshot = snapshots.get(worktreeId)
    if (!snapshot) {
      for (const [key, candidate] of snapshots.entries()) {
        if (worktreeIdsEqual(key, worktreeId)) {
          snapshot = candidate
          break
        }
      }
    }
    if (!snapshot) {
      return null
    }
    const pick = runtime.parts.tabs.clientSessionTabSelections.newestNewerPhoneChatPick({
      worktreeId: snapshot.worktree,
      snapshot,
      callerDeviceId: pairedDeviceId,
      currentActiveTabId: params.activeTabId,
      currentActiveSessionId: params.activeSessionId,
      isOwnerMobileDevice: (deviceId) =>
        runtime.parts.host.botShareDevices?.isOwnerMobileDevice?.(deviceId) === true
    })
    return pick
      ? {
          tabId: pick.tabId,
          sessionId: pick.sessionId,
          title: pick.title,
          selectedAt: pick.selectedAt
        }
      : null
  }
})
