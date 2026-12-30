import { defineMethod } from '../../core'
import { SessionTabsUnsubscribe } from '#shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import { SessionTabsUnsubscribeAllParams } from '#shared/rpc-contract/session-tabs/session-tabs-params'
import { getExplicitWorktreeIdSelector } from '../../../workspaces/catalog/runtime-worktree-selection'
import { worktreeIdentityKey } from '#shared/worktree/id'
import { MEMBER_OWN, MEMBER_SCOPED } from '../../callers/rpc-method-callers'

export const SESSION_TABS_UNSUBSCRIBE_METHOD = defineMethod({
  name: 'session.tabs.unsubscribe',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: SessionTabsUnsubscribe,
  handler: async (
    params,
    { runtime, connectionId, pairedDeviceId, subscriptionRegistrationVersion }
  ) => {
    const worktreeId =
      getExplicitWorktreeIdSelector(params.worktree) ??
      (
        await runtime.parts.tabs.listMobileSessionTabs(params.worktree, pairedDeviceId, {
          includeAgentSenders: false
        })
      ).worktree
    const connection = connectionId ?? 'local'
    const cleanupPrefix = `session.tabs:${connection}:${worktreeIdentityKey(worktreeId)}`
    if (params.subscriptionId) {
      runtime.parts.events.subscriptions.cleanup(`${cleanupPrefix}:${params.subscriptionId}`)
      return { unsubscribed: true }
    }
    runtime.parts.events.subscriptions.cleanup(cleanupPrefix)
    // Spare subscribes registered after this unsubscribe arrived.
    runtime.parts.events.subscriptions.cleanupByPrefix(
      `${cleanupPrefix}:`,
      subscriptionRegistrationVersion
    )
    return { unsubscribed: true }
  }
})

export const SESSION_TABS_UNSUBSCRIBE_ALL_METHOD = defineMethod({
  name: 'session.tabs.unsubscribeAll',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'execution-host', teammate: MEMBER_OWN },
  params: SessionTabsUnsubscribeAllParams,
  handler: async (params, { runtime, connectionId }) => {
    const cleanupPrefix = `session.tabs:${connectionId ?? 'local'}:*`
    if (params?.subscriptionId) {
      runtime.parts.events.subscriptions.cleanup(`${cleanupPrefix}:${params.subscriptionId}`)
      return { unsubscribed: true }
    }
    runtime.parts.events.subscriptions.cleanup(cleanupPrefix)
    runtime.parts.events.subscriptions.cleanupByPrefix(`${cleanupPrefix}:`)
    return { unsubscribed: true }
  }
})
