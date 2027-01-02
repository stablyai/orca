import {
  SessionTabPhonePickParams,
  WorktreeTabSelector
} from '#shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { isPersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { worktreeIdsEqual } from '#shared/worktree/id'
import { isTeammateViewDevice } from '../../../../bots/team-share/teammate-view-caller'
import {
  HOST_DESKTOP_SELECTION_ID,
  nextExplicitPickSeq
} from '../../../client/navigation/client-session-tab-selection'
import { defineMethod, type RpcContext } from '../../core'

async function resolveOwnerBotHome(worktree: string, context: RpcContext) {
  const { runtime, pairedDeviceId, clientKind, callerScope } = context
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
      runtime.parts.catalog.getExplicitSessionWorktreeIdSelector(worktree) ??
      (await runtime.parts.catalog.resolveWorkspaceSelector(worktree)).id
  } catch {
    return null
  }
  if (!worktreeId || isPersonWorkspaceKey(worktreeId)) {
    return null
  }
  const bots = runtime.parts.host.store?.getBots() ?? []
  if (
    !bots.some((bot) => worktreeIdsEqual(folderWorkspaceKey(bot.folderWorkspaceId), worktreeId))
  ) {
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
  return { worktreeId: snapshot?.worktree ?? worktreeId, snapshot }
}

export const SESSION_TAB_PHONE_PICK_METHOD = defineMethod({
  name: 'session.tabs.phonePick',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: SessionTabPhonePickParams,
  handler: async (params, context): Promise<RpcResultByMethod['session.tabs.phonePick']> => {
    const resolved = await resolveOwnerBotHome(params.worktree, context)
    if (!resolved?.snapshot) {
      return null
    }
    const { runtime, pairedDeviceId } = context
    const pick = runtime.parts.tabs.clientSessionTabSelections.newestNewerPhoneChatPick({
      worktreeId: resolved.snapshot.worktree,
      snapshot: resolved.snapshot,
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

export const SESSION_TAB_RECORD_DESKTOP_PICK_METHOD = defineMethod({
  name: 'session.tabs.recordDesktopPick',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: WorktreeTabSelector,
  handler: async (
    params,
    context
  ): Promise<RpcResultByMethod['session.tabs.recordDesktopPick']> => {
    const requestedAt = Date.now()
    const requestedSeq = nextExplicitPickSeq()
    const resolved = await resolveOwnerBotHome(params.worktree, context)
    if (!resolved) {
      return false
    }
    return context.runtime.parts.tabs.clientSessionTabSelections.recordCallerPickBaseline(
      resolved.worktreeId,
      context.pairedDeviceId ?? HOST_DESKTOP_SELECTION_ID,
      requestedAt,
      requestedSeq,
      resolved.snapshot
    )
  }
})
