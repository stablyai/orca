import { withSpan } from '../../../../observability/tracer'
import '../../../../../shared/remote-runtime/protocol/protocol-version'
import { SESSION_TAB_CLOSE_INTENT_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { defineMethod } from '../../core'
import {
  CloseLifecycleTab,
  CloseTab
} from '../../../../../shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import { assertProjectedSessionTabVisible } from './session-tab-browser-placement-projection'
import { assertAgentSessionTabDestructiveMutationSupported } from './session-tab-agent-status-projection'
import { projectSessionTabsForClient } from './session-tabs-inventory'
import { resolveSessionTabTarget } from './session-tab-target'

export const SESSION_TAB_CLOSE_METHODS = [
  defineMethod({
    name: 'session.tabs.close',
    permission: 'workspace',
    share: 'not-shared',
    params: CloseTab,
    handler: async (params, context) => {
      const tabTarget = await resolveSessionTabTarget(params, context, {
        allowTeammateWatched: true
      })
      if (context.clientKind) {
        const raw = await tabTarget.list()
        const visible = projectSessionTabsForClient(
          raw,
          context.clientKind,
          context.clientCapabilities,
          context.runtime,
          tabTarget.watched
        )
        assertProjectedSessionTabVisible(visible, params.tabId)
        assertAgentSessionTabDestructiveMutationSupported(
          raw,
          params.tabId,
          context.clientKind,
          context.clientCapabilities
        )
      }
      const requiresIntent =
        context.clientKind === undefined ||
        (context.clientKind === 'runtime' &&
          context.clientCapabilities?.includes(SESSION_TAB_CLOSE_INTENT_RUNTIME_CAPABILITY) ===
            true)
      return withSpan(
        'runtime.session-tabs.close',
        async (span) => {
          // Preserve legacy runtime closes: user clicks and cleanup have identical wire shapes.
          if (!params.reason && requiresIntent) {
            const result = await context.runtime.refuseUnattributedMobileSessionTabClose(
              params.tabId,
              { ...tabTarget, person: tabTarget.person }
            )
            span.setAttribute('decision', `refused-${result.refusalReason ?? 'missing-intent'}`)
            return result
          }
          const result = await context.runtime.closeMobileSessionTab(
            params.worktree,
            params.tabId,
            {
              person: tabTarget.person,
              reason: 'user',
              // Only explicit reasons prove confirmation; legacy reasonless closes do not.
              ...(params.force && params.reason !== undefined ? { force: true } : {}),
              ...(params.terminal ? { expectedTerminalHandle: params.terminal } : {}),
              ...(tabTarget.clientNavigationId
                ? { clientNavigationId: tabTarget.clientNavigationId }
                : {})
            }
          )
          span.setAttribute(
            'decision',
            result.refused ? `refused-${result.refusalReason ?? 'unknown'}` : 'allowed'
          )
          return result
        },
        {
          kind: 'client',
          attributes: {
            attribution: 'session-tab-close',
            runtimeId: context.runtime.getRuntimeId(),
            origin: context.clientKind ?? 'in-process',
            deviceId: context.pairedDeviceId ?? 'in-process',
            worktree: params.worktree,
            tabId: params.tabId,
            closeReason:
              params.reason ??
              (requiresIntent
                ? 'missing'
                : context.clientKind === 'mobile'
                  ? 'legacy-mobile-user'
                  : 'legacy-runtime-user'),
            connectionGeneration: context.connectionId ?? 'in-process',
            requestId: context.requestId ?? 'in-process'
          }
        }
      )
    }
  }),
  defineMethod({
    name: 'session.tabs.closeLifecycle',
    permission: 'workspace',
    share: 'not-shared',
    params: CloseLifecycleTab,
    handler: async (params, context) => {
      // The caller's own list, as every other session-tab write resolves it.
      const tabTarget = await resolveSessionTabTarget(params, context)
      if (context.clientKind) {
        const raw = await tabTarget.list()
        const visible = projectSessionTabsForClient(
          raw,
          context.clientKind,
          context.clientCapabilities,
          context.runtime
        )
        assertProjectedSessionTabVisible(visible, params.tabId)
        assertAgentSessionTabDestructiveMutationSupported(
          raw,
          params.tabId,
          context.clientKind,
          context.clientCapabilities
        )
      }
      return withSpan(
        'runtime.session-tabs.close-lifecycle',
        async (span) => {
          const result = await context.runtime.closeMobileSessionTab(
            params.worktree,
            params.tabId,
            {
              person: tabTarget.person,
              reason: params.reason,
              expectedPublicationEpoch: params.publicationEpoch,
              expectedTerminalHandle: params.terminal,
              ...(tabTarget.clientNavigationId
                ? { clientNavigationId: tabTarget.clientNavigationId }
                : {})
            }
          )
          span.setAttribute(
            'decision',
            result.refused ? `refused-${result.refusalReason ?? 'unknown'}` : 'allowed'
          )
          return result
        },
        {
          kind: 'client',
          attributes: {
            attribution: 'session-tab-lifecycle-close',
            runtimeId: context.runtime.getRuntimeId(),
            origin: context.clientKind ?? 'in-process',
            deviceId: context.pairedDeviceId ?? 'in-process',
            worktree: params.worktree,
            tabId: params.tabId,
            terminal: params.terminal,
            closeReason: params.reason,
            connectionGeneration: context.connectionId ?? 'in-process',
            requestId: context.requestId ?? 'in-process',
            publicationEpoch: params.publicationEpoch
          }
        }
      )
    }
  })
]
