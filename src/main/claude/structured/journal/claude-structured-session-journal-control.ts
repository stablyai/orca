import {
  bindClaudeContextUsageCapture,
  type ClaudeContextUsageCaptureOptions
} from '../../context-usage/claude-context-usage'
import type {
  StructuredAgentSessionEventSink,
  StructuredAgentSessionSinkAdmission
} from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { ClaudeStreamJsonConnection } from '../../claude-stream-json-connection'
import type {
  ClaudeJournalTranslator,
  ClaudeJournalTranslatorDeps
} from './claude-journal-translator-contract'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'
import { claudeTaskOutputRoot } from './claude-command-output-file'
import { ClaudeMcpAppCapture } from '../mcp-apps/claude-mcp-apps'
import type { ClaudeInitProof } from '../startup/claude-structured-init-proof'
import { claimClaudeFullAccessRefusalNotice } from '../permissions/claude-full-access-refusal-notice'
import type { ClaudeJournalBoundDelivery } from './claude-journal-bound-delivery'
import type {
  ClaudeAcquisitionAttempt,
  ClaudeSession,
  ClaudeAcquireCallbacks
} from '../claude-structured-session-state'

export function createClaudeSessionJournalTranslator(
  sink: StructuredAgentSessionEventSink | undefined,
  fallbackIdPrefix: string,
  failure: Parameters<typeof createClaudeJournalFailureHandler>[0],
  currentSession: () => ClaudeSession | null,
  acceptStartupFailure: (message: Record<string, unknown>) => boolean,
  cliOwner?: ClaudeJournalTranslatorDeps['cliOwner']
): ClaudeJournalTranslator | null {
  const { attempt } = failure
  attempt.delivery.onFailure = createClaudeJournalFailureHandler(failure)
  attempt.delivery.bind(sink)
  return sink
    ? createClaudeJournalTranslator({
        sink,
        delivery: attempt.delivery,
        account: () => attempt.launch?.account,
        commandOutputPlace: () => {
          const { launch } = attempt
          const root = launch ? claudeTaskOutputRoot(launch.env ?? process.env) : null
          return launch && root ? { root, cwd: launch.cwd } : null
        },
        ...(cliOwner ? { cliOwner } : {}),
        externalAuth: () => currentSession()?.usesExternalAuth === true,
        model: () => {
          const session = currentSession()
          return (
            session?.appliedInputOptions.get('model') ??
            session?.options.get('model') ??
            session?.launchIntent?.model ??
            session?.reportedOptions.model
          )
        },
        fallbackIdPrefix,
        goalBackgroundWork: () =>
          currentSession()?.backgroundTasks.goalBackgroundWork ?? 'unverifiable',
        onBackgroundTaskJournalFailure: createClaudeJournalFailureHandler(failure),
        handedOff: () => attempt.connection?.handedOff === true,
        bindPromptItemId: (itemId, promptKey) =>
          attempt.prompts.bindJournalItemId(itemId, promptKey),
        acceptStartupFailure,
        fullAccessRefusalNotice: () => {
          const session = currentSession()
          return session ? claimClaudeFullAccessRefusalNotice(session) : null
        },
        takeAccountOverrideNotice: () => {
          const session = currentSession()
          const notice = session?.accountOverrideNotice ?? null
          if (session && notice) {
            session.accountOverrideNotice = null
          }
          return notice
        },
        steerAwaitingEcho: () =>
          currentSession()?.dispatchWaiters.some((waiter) => waiter.steers) ?? false,
        mcpApps: new ClaudeMcpAppCapture(() => {
          const session = currentSession()
          const mcp = session?.connection.closed ? undefined : session?.connection.mcp
          return session && mcp ? { mcp, capabilities: session.capabilities } : null
        })
      })
    : null
}

export function createClaudeJournalFailureHandler(input: {
  attempt: ClaudeAcquisitionAttempt
  initProof: ClaudeInitProof
  callbacks: ClaudeAcquireCallbacks
  sessionId: string
}): (error: Error) => void {
  return (error) => {
    if (!input.attempt.published) {
      input.initProof.reject(error)
      return
    }
    const connection = input.attempt.connection
    if (connection) {
      void connection
        .close()
        .catch(() => false)
        .finally(() => input.callbacks.handleExit(input.sessionId, input.attempt, error))
    }
  }
}

// Retry on drain because the provider may send no further events.
function retryOwedWritesOnDrain(
  translator: ClaudeJournalTranslator | null
): StructuredAgentSessionSinkAdmission {
  const tasks = translator?.retryPendingTaskRows?.() ?? { accepted: true }
  if (!tasks.accepted && tasks.reason === 'backpressure') {
    return tasks
  }
  return translator?.retryPendingCancellations?.() ?? { accepted: true }
}

export function bindClaudeJournalReadingControl(
  sink: StructuredAgentSessionEventSink | undefined,
  connection: Pick<ClaudeStreamJsonConnection, 'pauseReading' | 'resumeReading'>,
  translator: ClaudeJournalTranslator | null,
  delivery?: ClaudeJournalBoundDelivery
): (() => void) | undefined {
  if (!connection.pauseReading || !connection.resumeReading) {
    return undefined
  }
  let sinkPaused = false
  let journalPaused = false
  const resume = () => {
    if (!sinkPaused && !journalPaused) {
      connection.resumeReading?.()
    }
  }
  const unbindDelivery = delivery?.bindReadingControl({
    pauseReading: () => {
      journalPaused = true
      connection.pauseReading?.()
    },
    resumeReading: () => {
      journalPaused = false
      resume()
    }
  })
  const unbindSink = sink?.bindReadingControl?.({
    pauseReading: () => {
      sinkPaused = true
      connection.pauseReading?.()
    },
    resumeReading: () => {
      sinkPaused = false
      const retried = retryOwedWritesOnDrain(translator)
      if (!sinkPaused && (retried.accepted || retried.reason !== 'backpressure')) {
        resume()
      }
    }
  })
  return () => {
    unbindDelivery?.()
    unbindSink?.()
  }
}

export function bindClaudeConnectionJournalControls(
  sink: StructuredAgentSessionEventSink | undefined,
  connection: ClaudeStreamJsonConnection,
  translator: ClaudeJournalTranslator | null,
  capture: ClaudeContextUsageCaptureOptions,
  delivery?: ClaudeJournalBoundDelivery
): (() => void) | undefined {
  const unbinds = [
    bindClaudeJournalReadingControl(sink, connection, translator, delivery),
    bindClaudeContextUsageCapture(connection, translator, capture)
  ].filter((unbind): unbind is () => void => unbind !== undefined)
  return unbinds.length === 0
    ? undefined
    : () => {
        for (const unbind of unbinds) {
          unbind()
        }
      }
}
