import type { AgentProviderSessionMetadata } from '../../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { startStructuredAgentSessionReadTransport } from './structured-agent-session-read-transport'
import {
  forgetStructuredAgentSessionProviderReceipts,
  noteStructuredAgentSessionProviderReceived
} from '../delivery/structured-agent-session-provider-receipts'
import { nativeChatShowsPromptSuggestions } from '../../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { StructuredAgentSessionAction } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { createReadOwnerCommandCredit } from './structured-agent-session-read-owner-command-credit'
import { createStructuredAgentSessionReadHydrate } from './structured-agent-session-read-hydrate'
import type { createStructuredAgentSessionPRLinkObserver } from './structured-agent-session-pr-link-observer'
import type {
  StructuredAgentSessionReadEffects,
  StructuredAgentSessionReadSnapshot,
  StructuredAgentSessionReplyTextInterest
} from './structured-agent-session-read-owner-contract'

export function createReadOwnerTransport(
  target: RuntimeClientTarget | null,
  sessionId: string,
  {
    getSnapshot,
    getReplyText,
    apply,
    setProviderSession,
    commandListeners,
    observePRLinks,
    commandCredit,
    invalidateOlderPages
  }: {
    getSnapshot: () => StructuredAgentSessionReadSnapshot
    getReplyText: () => StructuredAgentSessionReplyTextInterest
    apply: (action: StructuredAgentSessionAction) => void
    setProviderSession: (providerSession: AgentProviderSessionMetadata | undefined) => void
    commandListeners: ReadonlySet<() => void>
    observePRLinks: ReturnType<typeof createStructuredAgentSessionPRLinkObserver>
    commandCredit: ReturnType<typeof createReadOwnerCommandCredit>
    invalidateOlderPages: () => void
  }
) {
  let stopActiveRun: (() => void) | null = null
  const retiredHistoryRead = (): boolean => true
  let captureActiveHistoryReadGuard = (): (() => boolean) => retiredHistoryRead
  const hydrate = createStructuredAgentSessionReadHydrate({
    target,
    sessionId,
    getState: () => getSnapshot().state,
    apply,
    setProviderSession
  })

  const start = (effects: StructuredAgentSessionReadEffects): void => {
    if (!target) {
      return
    }
    if (getSnapshot().state.epoch === null) {
      apply({ type: 'loading' })
    }
    const transport = startStructuredAgentSessionReadTransport({
      showsPromptSuggestions: nativeChatShowsPromptSuggestions(effects.getState().settings),
      replyText: getReplyText(),
      subscribeRetryNow: effects.subscribeRetryNow,
      applyRequests: apply,
      applyEvent: (event, options) => {
        const lostCommands =
          getSnapshot().state.commands != null && 'commands' in event && event.commands === null
        apply({ type: 'event', event, ...options })
        if (
          event.type !== 'end' &&
          (event.commandsChanged || options?.opensSubscription || lostCommands)
        ) {
          commandListeners.forEach((listener) => listener())
        }
        observePRLinks(event, effects.getState)
      },
      applyError: (message, refusal) => {
        // After loading, transport failures retain history while retrying; host refusals are explicit answers to show.
        if (getSnapshot().state.epoch !== null && refusal === undefined) {
          return
        }
        apply({ type: 'error', message, refusal })
      },
      getCursor: () => getSnapshot().state.cursor,
      ...commandCredit.forRun(),
      onHistoryReadInvalidated: invalidateOlderPages,
      ...(target.kind === 'local'
        ? {
            onProviderReceived: (id: string) =>
              noteStructuredAgentSessionProviderReceived(sessionId, id)
          }
        : {}),
      hydrate: getSnapshot().state.epoch === null ? hydrate : undefined,
      sessionId,
      target
    })
    captureActiveHistoryReadGuard = transport.captureHistoryReadGuard
    stopActiveRun = () => {
      captureActiveHistoryReadGuard = () => retiredHistoryRead
      transport.dispose()
      if (target.kind === 'local') {
        forgetStructuredAgentSessionProviderReceipts(sessionId)
      }
      stopActiveRun = null
      commandCredit.lost()
    }
  }

  return {
    start,
    stop: () => stopActiveRun?.(),
    captureHistoryReadGuard: () => captureActiveHistoryReadGuard()
  }
}
