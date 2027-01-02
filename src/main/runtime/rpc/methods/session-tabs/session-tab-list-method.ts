import { defineMethod } from '../../core'
import { SessionTabListRead } from '#shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import { unreadVerdictClient } from '../../../../bots/team-share/teammate-rules'
import { projectSessionTabsForClient } from './session-tabs-inventory'
import { budgetMobileSessionTabsReply } from './session-tabs-mobile-sender-budget'
import { projectSessionTabUnreadForClient } from './session-tab-unread-projection'
import { prepareStructuredTabsIfSupported } from './structured-session-tab-restore'
import { hasClientUnsavedEditorWorktree } from '../../../../workspaces/cleanup/workspace-cleanup-client-unsaved-editors'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_SCOPED } from '../../callers/rpc-method-callers'

export const SESSION_TAB_LIST_METHOD = defineMethod({
  name: 'session.tabs.list',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: SessionTabListRead,
  handler: async (
    params,
    {
      runtime,
      requestId,
      pairedDeviceId,
      pairedDeviceParentId,
      clientKind,
      clientCapabilities,
      callerScope
    }
  ): Promise<RpcResultByMethod['session.tabs.list']> => {
    await prepareStructuredTabsIfSupported({ runtime, clientKind, clientCapabilities })
    // A watched list (another person's) is read as it is: no device's pick, no page observation.
    const raw = params.person
      ? (await runtime.parts.tabs.clientTabLists.readViewed(params.worktree, params.person)).frame
      : await runtime.parts.tabs.listMobileSessionTabs(params.worktree, pairedDeviceId, {
          includeInitialSurfaceLaunch: true
        })
    const result = projectSessionTabUnreadForClient(
      runtime,
      projectSessionTabsForClient(
        raw,
        clientKind,
        clientCapabilities,
        runtime.parts.browser,
        !!params.person
      ),
      unreadVerdictClient(callerScope, clientKind, params.person !== undefined)
    )
    if (!params.person) {
      runtime.parts.tabs.observeClientHostedPageSnapshots([result], pairedDeviceId)
    }
    const budgeted = budgetMobileSessionTabsReply(
      result,
      clientKind,
      requestId,
      clientCapabilities,
      pairedDeviceParentId
    )
    return !params.person && hasClientUnsavedEditorWorktree(runtime, result.worktree)
      ? { ...budgeted, hasClientUnsavedEditors: true }
      : budgeted
  }
})
