import {
  bindClaudeContextUsageCapture,
  type ClaudeContextUsageCaptureOptions
} from '../../context-usage/claude-context-usage'
import type {
  StructuredAgentSessionEventSink,
  StructuredAgentSessionSinkAdmission
} from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { ClaudeStreamJsonConnection } from '../../claude-stream-json-connection'
import type { ClaudeJournalTranslator } from './claude-journal-translator-contract'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'
import type { ClaudeInitProof } from '../startup/claude-structured-init-proof'
import { claimClaudeFullAccessRefusalNotice } from '../permissions/claude-full-access-refusal-notice'
import type { ClaudeJournalBoundDelivery } from './claude-journal-bound-delivery'
import { join } from 'node:path'
import { keptClaudeAgentRelay } from '../../relay/claude-kept-agent-connection'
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
  acceptStartupFailure: (message: Record<string, unknown>) => boolean
): ClaudeJournalTranslator | null {
  const { attempt } = failure
  attempt.delivery.onFailure = createClaudeJournalFailureHandler(failure)
  attempt.delivery.bind(sink)
  const translator = sink
    ? createClaudeJournalTranslator({
        sink,
        delivery: attempt.delivery,
        account: () => attempt.launch?.account,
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
        steerAwaitingEcho: () =>
          currentSession()?.dispatchWaiters.some((waiter) => waiter.steers) ?? false,
        forkedCommands: {
          sink,
          writable: () => attempt.delivery.accepting,
          // Only a process this acquisition launched: a kept agent's older work keeps its own path.
          route: () => {
            const { launch, connection } = attempt
            const session = currentSession()
            return launch &&
              connection &&
              session?.connection === connection &&
              !connection.closed &&
              !attempt.cancelled &&
              !attempt.delivery.closed &&
              keptClaudeAgentRelay(connection) === null
              ? {
                  projectsDir: join(launch.claudeConfigDir, 'projects'),
                  cwd: launch.cwd,
                  providerSessionId: launch.providerSessionId
                }
              : null
          }
        }
      })
    : null
  attempt.delivery.onDisposed = () => translator?.forkedCommands?.dispose()
  attempt.delivery.onDrained = () => translator?.forkedCommands?.retryHeld()
  return translator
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
  translator?.forkedCommands?.retryHeld()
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
