import { withSpan } from '../../../../observability/tracer'
import { SESSION_TAB_CLOSE_INTENT_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import {
  CloseLifecycleTab,
  CloseTab,
  WorktreeTabSelector
} from '../../../../../shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import { assertProjectedSessionTabVisible } from './session-tab-browser-placement-projection'
import { assertAgentSessionTabDestructiveMutationSupported } from './session-tab-agent-status-projection'
import { projectSessionTabsForClient } from './session-tabs-inventory'
import { resolveSessionTabTarget } from './session-tab-target'
import { refusedMobileSessionTabClose } from '../../../session-lifecycle/close/mobile-session-tab-close-outcome'
import { finishRetiredChatClose } from './finish-retired-chat-close'
import { callerTabPerson } from '../../../../bots/team-share/teammate-rules'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_SCOPED } from '../../callers/rpc-method-callers'

export const SESSION_TAB_CLOSE_METHODS = [
  defineLayoutWriteMethod({
    name: 'session.tabs.close',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: CloseTab,
    handler: async (params, context): Promise<RpcResultByMethod['session.tabs.close']> => {
      const tabTarget = await resolveSessionTabTarget(params, context, {
        allowTeammateWatched: true
      })
      if (params.retiredChatSessionId) {
        if (
          params.reason !== 'user' ||
          tabTarget.watched ||
          context.callerScope?.kind === 'bot-share' ||
          params.terminal
        ) {
          throw new Error('forbidden')
        }
        return finishRetiredChatClose(
          context,
          await tabTarget.list(),
          params.tabId,
          params.retiredChatSessionId
        )
      }
      if (context.clientKind) {
        const raw = await tabTarget.list()
        const visible = projectSessionTabsForClient(
          raw,
          context.clientKind,
          context.clientCapabilities,
          context.runtime.parts.browser,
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
            const result =
              await context.runtime.parts.tabClose.refuseUnattributedMobileSessionTabClose(
                params.tabId,
                { ...tabTarget, person: tabTarget.person }
              )
            span.setAttribute('decision', `refused-${result.refusalReason ?? 'missing-intent'}`)
            return result
          }
          const { records } = context.runtime.parts
          const typedAt =
            params.terminal && params.typed !== undefined
              ? records.resolveLiveLeafForHandle(params.terminal)?.ptyId
              : null
          if (typedAt && !records.terminalRunFacts.claimClose(typedAt, params.typed ?? 0)) {
            return refusedMobileSessionTabClose('stale-terminal')
          }
          const result = await context.runtime.parts.tabClose.closeMobileSessionTab(
            params.worktree,
            params.tabId,
            {
              person: tabTarget.person,
              reason: 'user',
              // Only explicit reasons prove confirmation; legacy reasonless closes do not.
              ...(params.force && params.reason !== undefined ? { force: true } : {}),
              ...(params.pinConfirmed && params.reason !== undefined ? { pinConfirmed: true } : {}),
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
            runtimeId: context.runtime.parts.host.getRuntimeId(),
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
  defineLayoutWriteMethod({
    name: 'session.tabs.closeLifecycle',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', homeTabs: 'hostList' }
    },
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
          context.runtime.parts.browser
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
          const result = await context.runtime.parts.tabClose.closeMobileSessionTab(
            params.worktree,
            params.tabId,
            {
              person: tabTarget.person,
              reason: params.reason,
              // COMPAT(session-tabs-clients): session.tabs clients' publication fence on closes; remove once no supported client (phone or older desktop) speaks session.tabs.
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
            runtimeId: context.runtime.parts.host.getRuntimeId(),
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
  }),
  // Commits a main-owned workspace close and waits for publication.
  defineLayoutWriteMethod({
    name: 'session.tabs.reopenClosed',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: WorktreeTabSelector,
    handler: async (params, { runtime, pairedDeviceId, clientKind, callerScope }) =>
      runtime.parts.tabEdits.reopenClosedSessionTab(params.worktree, {
        pairedDeviceId,
        clientKind,
        person: callerTabPerson(callerScope)
      })
  })
]
