import type { AgentProviderSessionMetadata } from '../../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { startStructuredAgentSessionReadTransport } from './structured-agent-session-read-transport'
import { nativeChatShowsPromptSuggestions } from '../../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { createReadOwnerCommandCredit } from './structured-agent-session-read-owner-command-credit'
import { createStructuredAgentSessionReadHydrate } from './structured-agent-session-read-hydrate'
import type { createStructuredAgentSessionPRLinkObserver } from './structured-agent-session-pr-link-observer'
import { warmWorkerDockFeed } from '../../../tools/tasks/dock/worker-dock-feed'
import type { createReadOwnerReplyTextInterest } from './structured-agent-session-reply-text-interest'
import type { createReadOwnerStaging } from './structured-agent-session-read-snapshot-store'
import type {
  StructuredAgentSessionReadEffects,
  StructuredAgentSessionReadSnapshot
} from './structured-agent-session-read-owner-contract'

export function createReadOwnerTransport(
  target: RuntimeClientTarget | null,
  sessionId: string,
  {
    getSnapshot,
    replyTextInterest,
    staging,
    setProviderSession,
    commandListeners,
    observePRLinks,
    commandCredit,
    invalidateOlderPages
  }: {
    getSnapshot: () => StructuredAgentSessionReadSnapshot
    replyTextInterest: ReturnType<typeof createReadOwnerReplyTextInterest>
    staging: Pick<ReturnType<typeof createReadOwnerStaging>, 'apply' | 'waitForStaging'>
    setProviderSession: (providerSession: AgentProviderSessionMetadata | undefined) => void
    commandListeners: ReadonlySet<() => void>
    observePRLinks: ReturnType<typeof createStructuredAgentSessionPRLinkObserver>
    commandCredit: ReturnType<typeof createReadOwnerCommandCredit>
    invalidateOlderPages: () => void
  }
) {
  let stopActiveRun: (() => void) | null = null
  let flushActiveRun: (() => void) | null = null
  let warmDock: { source: string; release: () => void } | null = null
  const releaseWarmDock = (): void => {
    warmDock?.release()
    warmDock = null
  }
  const observeWorkerDock = (): void => {
    const presence = replyTextInterest.shown()
      ? getSnapshot().state.backgroundTasks?.workerDock
      : undefined
    if (!target || !presence?.open) {
      releaseWarmDock()
      return
    }
    const source = presence.revision.split(':')[0] ?? ''
    if (warmDock && warmDock.source === source) {
      return
    }
    releaseWarmDock()
    const warm = warmWorkerDockFeed(target, sessionId, presence)
    warmDock = { source, release: warm.release }
    staging.waitForStaging(warm.answered)
  }
  const retiredHistoryRead = (): boolean => true
  let captureActiveHistoryReadGuard = (): (() => boolean) => retiredHistoryRead
  const hydrate = createStructuredAgentSessionReadHydrate({
    target,
    sessionId,
    getState: () => getSnapshot().state,
    apply: staging.apply,
    setProviderSession
  })

  const start = (effects: StructuredAgentSessionReadEffects): void => {
    if (!target) {
      return
    }
    if (getSnapshot().state.epoch === null) {
      staging.apply({ type: 'loading' })
    }
    const transport = startStructuredAgentSessionReadTransport({
      showsPromptSuggestions: nativeChatShowsPromptSuggestions(effects.getState().settings),
      replyText: replyTextInterest.replyText,
      subscribeRetryNow: effects.subscribeRetryNow,
      applyRequests: staging.apply,
      applyEvent: (event, options) => {
        const lostCommands =
          getSnapshot().state.commands != null && 'commands' in event && event.commands === null
        staging.apply({ type: 'event', event, ...options })
        if (
          event.type !== 'end' &&
          (event.commandsChanged || options?.opensSubscription || lostCommands)
        ) {
          commandListeners.forEach((listener) => listener())
        }
        observePRLinks(event, effects.getState)
        observeWorkerDock()
      },
      applyError: (message, refusal) => {
        // After loading, transport failures retain history while retrying; host refusals are explicit answers to show.
        if (getSnapshot().state.epoch !== null && refusal === undefined) {
          return
        }
        staging.apply({ type: 'error', message, refusal })
      },
      getCursor: () => getSnapshot().state.cursor,
      ...commandCredit.forRun(),
      onHistoryReadInvalidated: invalidateOlderPages,
      hydrate: getSnapshot().state.epoch === null ? hydrate : undefined,
      sessionId,
      target
    })
    captureActiveHistoryReadGuard = transport.captureHistoryReadGuard
    flushActiveRun = transport.flush
    stopActiveRun = () => {
      captureActiveHistoryReadGuard = () => retiredHistoryRead
      flushActiveRun = null
      transport.dispose()
      releaseWarmDock()
      stopActiveRun = null
      commandCredit.lost()
    }
  }

  return {
    start,
    stop: () => stopActiveRun?.(),
    flushPending: () => flushActiveRun?.(),
    captureHistoryReadGuard: () => captureActiveHistoryReadGuard()
  }
}
