import { vi } from 'vitest'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { openStopJournal } from '../../../native-chat/agent-session-journal/journal-stop-writer.test-fixture'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { codexAcquisitionNotificationHandler } from '../acquisition/codex-structured-acquisition-notification'
import { CodexAcquisitionWindow } from '../acquisition/codex-structured-acquisition-window'
import { CodexBackgroundTaskTracker } from '../background-work/codex-background-task-tracker'
import { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import { createCodexJournalTranslator } from '../journal/codex-structured-journal-translation'
import { withCodexRetryStop } from '../turns/codex-provider-retry-budget'
import { createCodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import { dispatchCodexTurn } from '../turns/codex-structured-turn-start'
import { CodexComposerPredictions } from '../turns/codex-composer-predictions'
import { emitCodexSessionEvent } from './codex-structured-provider-events'
import {
  createCodexStructuredNotificationRetry,
  type CodexStructuredNotificationRetry
} from './codex-structured-notification-retry'
import {
  codexSessionLifecycle,
  requireLiveCodexSession,
  type CodexSession
} from './codex-structured-session-state'
import { createCodexRetryBudgetTranslator } from './codex-stalled-retry-settlement'

const CHAT = 'chat'
export const THREAD = 'thread'
export const TURN = 'turn'
export const TEN_MINUTES = 600_000
export const cleanups: (() => void)[] = []

export function harness() {
  const journal = openStopJournal()
  const translator = createCodexJournalTranslator({
    sink: journal.sink,
    primaryThreadId: () => THREAD,
    sessionId: CHAT
  })
  const request = vi.fn<CodexAppServerConnection['request']>(async () => ({}))
  const sessions = new Map<string, CodexSession>()
  const deps = {
    promptSuggestions: () => true,
    resolveLaunch: async () => {
      throw new Error('fixture uses the active transport')
    }
  }
  const predictions = new CodexComposerPredictions(sessions, () => deps)
  const notifications: CodexStructuredNotificationRetry = createCodexStructuredNotificationRetry({
    sessionFor: (id) => sessions.get(id),
    translate: createCodexRetryBudgetTranslator(
      sessions,
      deps,
      () => notifications,
      (session, event) => emitCodexSessionEvent(session, event, sessions, deps, predictions)
    )
  })
  let seq = 0
  let generation = 0
  const attach = (reattached = false) => {
    sessions.get(CHAT)?.retryBudget?.dispose()
    const acquisition = new CodexAcquisitionWindow()
    const lifecycle = codexSessionLifecycle(1, `attach-${++generation}`)
    const transport: CodexAppServerConnection = {
      request,
      pid: undefined,
      closed: false,
      notify: () => {},
      respond: () => {},
      respondWithError: () => {},
      close: async () => true,
      ...(reattached
        ? {
            relay: {
              reattached: true,
              ownServer: true,
              releaseOutput: () => {},
              recordSeq: () => seq,
              replayThrough: () => 10,
              endedWork: () => undefined,
              openWork: () => undefined
            }
          }
        : {})
    }
    acquisition.connection = transport
    const dispatchEchoes = createCodexDispatchEchoes()
    sessions.set(CHAT, {
      ...lifecycle,
      connection: transport,
      threadId: THREAD,
      activeTurnIds: new Set(reattached ? [TURN] : []),
      abortedTurnIds: new Set(),
      options: new Map(),
      reportedOptions: {},
      prompts: acquisition.prompts,
      backgroundTasks: new CodexBackgroundTaskTracker(THREAD, new CodexSubagentExecutions()),
      dispatchEchoes,
      translator
    })
    const receive = codexAcquisitionNotificationHandler({
      acquisition,
      live: { generation: lifecycle.acquisitionGeneration, session: () => sessions.get(CHAT) },
      sessionId: CHAT,
      dispatchEchoes,
      primaryThreadId: () => THREAD,
      notificationRetries: notifications,
      deliver: (_window, _id, event) => event(),
      now: Date.now
    })
    acquisition.drain()
    return (method: string, params: Record<string, unknown> = {}, replayed?: true) =>
      receive(method, { threadId: THREAD, turnId: TURN, ...params }, replayed)
  }
  let frame = attach()
  frame('turn/started', { turn: { id: TURN } })
  cleanups.push(() => {
    sessions.get(CHAT)?.retryBudget?.dispose()
    notifications.clear(CHAT, null)
    translator.dispose()
    journal.close()
  })
  return {
    request,
    wantSuggestions: () => predictions.interestChanged(CHAT, true),
    send: () =>
      dispatchCodexTurn(
        requireLiveCodexSession(sessions, CHAT),
        {
          sessionId: CHAT,
          clientMessageId: 'next-send',
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Next request' }] }
        },
        undefined
      ),
    frame: (...args: Parameters<typeof frame>) => frame(...args),
    attach: () => {
      frame = attach(true)
    },
    setSeq: (value: number) => {
      seq = value
    },
    stop: () => {
      const release = Promise.withResolvers<void>()
      const result = withCodexRetryStop(
        sessions,
        { sessionId: CHAT, fence: 1 },
        () => release.promise
      )
      return async () => {
        release.resolve()
        await result
      }
    },
    retry: (message: string, status = 503, replayed?: true) =>
      frame(
        'error',
        {
          willRetry: true,
          error: {
            message: 'Reconnecting',
            additionalDetails: message,
            codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: status } }
          }
        },
        replayed
      ),
    outcomes: () =>
      journal.items().flatMap(({ body }) => readAgentJournalTurn(body)?.outcome ?? []),
    failures: () =>
      journal
        .items()
        .flatMap(({ body }) =>
          body.kind === 'status' && body.failure?.kind !== 'providerRetrying' && body.failure
            ? [body.failure]
            : []
        )
  }
}
