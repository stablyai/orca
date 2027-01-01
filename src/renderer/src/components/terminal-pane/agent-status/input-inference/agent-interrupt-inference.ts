import {
  AGENT_STATUS_STALE_AFTER_MS,
  isAgentStatusFresh as isExplicitAgentStatusFresh
} from '#shared/agent-status/contracts/agent-status-freshness'
import {
  statusHarnessOf,
  type AgentStatusEntry
} from '#shared/agent-status/contracts/agent-status-types'
import {
  AGENT_INTERRUPT_SETTLE_MS,
  isNavigationEscapeIntent,
  requiresDoubleEscapeInterrupt,
  shouldIgnoreInterruptIntent,
  type AgentInterruptInferenceRequest,
  type AgentInterruptInputIntent
} from '#shared/agent-status/lifecycle/agent-interrupt-intent'
import { isAskUserQuestionTool } from '#shared/agent-status/lifecycle/agent-question-answered-intent'

export type AgentInterruptInference = {
  observeInputIntent(
    intent: AgentInterruptInputIntent,
    entry?: AgentStatusEntry | null,
    baselineSequence?: number
  ): boolean | Promise<boolean> | undefined
  flushPending(): boolean | Promise<boolean>
  dispose(): void
}

type AgentInterruptInferenceDeps = {
  paneKey: string
  getStatusEntry: () => AgentStatusEntry | undefined
  inferInterrupt: (request: AgentInterruptInferenceRequest) => boolean | Promise<boolean> | void
  hasClaudeTerminal?: () => boolean
  now?: () => number
  setTimer?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
}

type CapturedInterruptBaseline = {
  updatedAt: number
  stateStartedAt: number
  prompt: string
  agentType: AgentStatusEntry['agentType']
  harness?: AgentStatusEntry['harness']
  intent: AgentInterruptInputIntent
  inputCount?: number
}

function shouldFlushInterruptImmediately(
  baseline: Pick<CapturedInterruptBaseline, 'agentType' | 'harness' | 'intent'>
): boolean {
  const harness = statusHarnessOf(baseline)
  return requiresDoubleEscapeInterrupt(harness, baseline.intent) || harness === 'gemini'
}

/** Skip working-state navigation Escape requests main would refuse; waiting AskUserQuestion dismissal still reaches answer inference. */
function isIgnorableNavigationEscape(
  harness: AgentStatusEntry['agentType'],
  intent: AgentInterruptInputIntent,
  state: AgentStatusEntry['state']
): boolean {
  return state === 'working' && isNavigationEscapeIntent(harness, intent)
}

function canInferInterrupt(entry: AgentStatusEntry, intent: AgentInterruptInputIntent): boolean {
  return (
    entry.state === 'working' ||
    (intent === 'plain-escape' &&
      entry.state === 'waiting' &&
      statusHarnessOf(entry) === 'claude' &&
      isAskUserQuestionTool(entry.toolName))
  )
}

function isSameTurnBaseline(
  left: CapturedInterruptBaseline,
  right: CapturedInterruptBaseline
): boolean {
  return (
    left.agentType === right.agentType &&
    left.prompt === right.prompt &&
    left.stateStartedAt === right.stateStartedAt
  )
}

export function createAgentInterruptInference({
  paneKey,
  getStatusEntry,
  inferInterrupt,
  hasClaudeTerminal,
  now = () => Date.now(),
  setTimer = (callback, ms) => setTimeout(callback, ms),
  clearTimer = (timer) => clearTimeout(timer)
}: AgentInterruptInferenceDeps): AgentInterruptInference {
  let disposed = false
  let pendingTimer: ReturnType<typeof setTimeout> | null = null
  let pendingBaseline: CapturedInterruptBaseline | null = null
  let doubleEscapeBaseline: CapturedInterruptBaseline | null = null
  let doubleEscapeTimer: ReturnType<typeof setTimeout> | null = null
  let latestBaselineSequence = 0

  const clearPendingTimer = (): void => {
    if (pendingTimer !== null) {
      clearTimer(pendingTimer)
      pendingTimer = null
    }
    pendingBaseline = null
  }

  const clearDoubleEscapeBaseline = (): void => {
    doubleEscapeBaseline = null
    if (doubleEscapeTimer !== null) {
      clearTimer(doubleEscapeTimer)
      doubleEscapeTimer = null
    }
  }

  const clearPending = (): void => {
    clearPendingTimer()
    clearDoubleEscapeBaseline()
  }

  const captureBaseline = (
    entry: AgentStatusEntry,
    intent: AgentInterruptInputIntent
  ): CapturedInterruptBaseline | null => {
    const agentType = entry.agentType
    if (
      !canInferInterrupt(entry, intent) ||
      !isExplicitAgentStatusFresh(entry, now(), AGENT_STATUS_STALE_AFTER_MS)
    ) {
      return null
    }
    return {
      updatedAt: entry.updatedAt,
      stateStartedAt: entry.stateStartedAt,
      prompt: entry.prompt,
      agentType,
      ...(entry.harness ? { harness: entry.harness } : {}),
      intent
    }
  }

  const flushPending = (): boolean | Promise<boolean> => {
    if (disposed) {
      return false
    }
    const baseline = pendingBaseline
    pendingTimer = null
    pendingBaseline = null
    if (!baseline) {
      return false
    }

    const entry = getStatusEntry()
    if (
      entry &&
      (!canInferInterrupt(entry, baseline.intent) ||
        entry.agentType !== baseline.agentType ||
        entry.prompt !== baseline.prompt ||
        entry.updatedAt !== baseline.updatedAt ||
        entry.stateStartedAt !== baseline.stateStartedAt ||
        !isExplicitAgentStatusFresh(entry, now(), AGENT_STATUS_STALE_AFTER_MS))
    ) {
      return false
    }
    if (!entry && now() - baseline.updatedAt > AGENT_STATUS_STALE_AFTER_MS) {
      return false
    }

    const result = inferInterrupt({
      paneKey,
      baselineUpdatedAt: baseline.updatedAt,
      baselineStateStartedAt: baseline.stateStartedAt,
      baselinePrompt: baseline.prompt,
      baselineAgentType: baseline.agentType,
      intent: baseline.intent,
      ...(baseline.inputCount !== undefined ? { inputCount: baseline.inputCount } : {})
    })
    return result ?? true
  }

  const flushPendingFromTimer = (): void => {
    void flushPending()
  }

  return {
    observeInputIntent(intent, capturedEntry, baselineSequence) {
      if (disposed) {
        return
      }
      if (baselineSequence !== undefined) {
        if (baselineSequence < latestBaselineSequence) {
          return
        }
        latestBaselineSequence = baselineSequence
      }
      const currentEntry = getStatusEntry()
      // Why: an older acknowledged write must not replace a newer turn's pending inference.
      if (capturedEntry !== undefined && currentEntry && currentEntry !== capturedEntry) {
        return
      }
      const entry = capturedEntry === undefined ? currentEntry : capturedEntry
      if (!entry) {
        clearPending()
        return
      }
      let baseline = captureBaseline(entry, intent)
      if (!baseline) {
        clearPending()
        return
      }
      const harness = statusHarnessOf(baseline)
      if (shouldIgnoreInterruptIntent(harness, intent)) {
        clearPending()
        return
      }
      // Navigation Escape proves no interrupt but must not revoke a prior Ctrl+C awaiting settlement.
      if (
        isIgnorableNavigationEscape(harness, intent, entry.state) &&
        (entry.harness !== 'claude' ||
          entry.programStatus ||
          pendingBaseline?.intent === 'ctrl-c' ||
          hasClaudeTerminal?.() !== false)
      ) {
        return
      }
      if (requiresDoubleEscapeInterrupt(harness, intent)) {
        const isSecondEscape =
          doubleEscapeBaseline !== null && isSameTurnBaseline(doubleEscapeBaseline, baseline)
        doubleEscapeBaseline = baseline
        clearPendingTimer()
        if (!isSecondEscape) {
          if (doubleEscapeTimer !== null) {
            clearTimer(doubleEscapeTimer)
          }
          // Expire first-Escape intent so an editor/menu cancel cannot arm an interrupt indefinitely.
          doubleEscapeTimer = setTimer(clearDoubleEscapeBaseline, AGENT_INTERRUPT_SETTLE_MS)
          return
        }
        clearDoubleEscapeBaseline()
        // Require a second Escape on the same turn because the first cancels TUI/editor navigation.
        baseline = { ...baseline, inputCount: 2 }
      } else {
        clearDoubleEscapeBaseline()
        clearPendingTimer()
      }
      pendingBaseline = baseline
      if (shouldFlushInterruptImmediately(baseline)) {
        // Flush before idle/done hooks overwrite the working baseline and erase the interrupted outcome.
        return flushPending()
      }
      pendingTimer = setTimer(flushPendingFromTimer, AGENT_INTERRUPT_SETTLE_MS)
      return undefined
    },
    flushPending,
    dispose() {
      disposed = true
      clearPending()
    }
  }
}
