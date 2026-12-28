import type {
  AgentCompletionCoordinatorOptions,
  AgentCompletionStatusSnapshot
} from './agent-completion-coordinator-types'
import type { RecognizedAgentProcess } from '../../../../../shared/agent-status/process/agent-process-recognition'
import type {
  AgentCompletionIdentityScope,
  LastCompletionIdentity
} from './agent-completion-identity-store'
import { sameAgentIdentity } from '../../../../../shared/agent-status/title/agent-title-owner'
import { isPiCompatibleAgentType } from '../../../../../shared/agent-launch/catalog/pi-agent-kind'
import {
  agentDoneQuietMs,
  createAttentionQuietGate
} from '../../../../../shared/agent-status/lifecycle/agent-transitions'
import { hookCompletionTitle } from './agent-completion-hook-title'
import * as announce from './agent-completion-announce-refusal'
import {
  carryHookAgent,
  completionIdentityFor,
  hookCompletionIdentity,
  mergeSameHookEnd,
  sameCompletionIdentity
} from './agent-completion-hook-end'

type CompletionSource = 'hook' | 'title' | 'process-exit'

const COMPLETION_REPLAY_GUARD_MS = 1_000

export type CompletionState = {
  currentTurn: number
  workingStatusObserved: boolean
  requiresFreshWorking: boolean
  lastCompletionToken: string | null
  lastCompletionAt: number
  lastCompletedTurn: number | null
  lastCompletionSource: CompletionSource | null
  lastCompletionIdentity: LastCompletionIdentity | null
  lastAttentionToken: string | null
  pendingHookDoneTimer: ReturnType<typeof setTimeout> | null
  pendingHookDoneTitle: string | null
  pendingHookDonePayload: AgentCompletionStatusSnapshot | null
  /** The last hook end this lane announced, to carry its agent onto a later end of its segment. */
  lastHookCompletionPayload: AgentCompletionStatusSnapshot | null
}

type ProcessState = {
  processSession: number
  lastForegroundAgent: RecognizedAgentProcess | null
  hasAgentRunEvidence: boolean
}

type CompletionControllerOptions = {
  options: AgentCompletionCoordinatorOptions
  state: CompletionState
  processState: ProcessState
  identityScope: AgentCompletionIdentityScope
}

export function createAgentCompletionNotificationController({
  options,
  state,
  processState,
  identityScope
}: CompletionControllerOptions) {
  function completionToken(source: CompletionSource): string {
    if (state.workingStatusObserved) {
      return `turn:${state.currentTurn}`
    }
    if (processState.lastForegroundAgent) {
      return `process:${processState.processSession}`
    }
    return `${source}:${state.currentTurn}:${processState.processSession}`
  }

  function hookCompletionAgentIdentity(payload: AgentCompletionStatusSnapshot): string | null {
    return payload.agentType?.trim().toLowerCase() || null
  }

  function doneShouldUseQuietWindow(payload: AgentCompletionStatusSnapshot): boolean {
    // Why: Pi/OMP emit milestone 'done' while still working, so route it through the quiet window so later work can cancel it.
    return (
      payload.mainAgent?.limitSwitchRegistered ||
      state.workingStatusObserved ||
      isPiCompatibleAgentType(hookCompletionAgentIdentity(payload))
    )
  }

  // Why: a restatement that names (or omits) the agent is the same needs-input, not a second one.
  function hookAttentionToken(payload: AgentCompletionStatusSnapshot): string {
    const identity = hookCompletionIdentity({ ...payload, agentType: undefined })
    if (identity) {
      return `identity:${identity}`
    }
    return [
      'turn',
      String(state.currentTurn),
      payload.state,
      payload.toolName ?? '',
      payload.toolInput ?? '',
      payload.prompt
    ].join(':')
  }

  function completionIdentityAlreadyNotified(
    completionIdentity: LastCompletionIdentity | null | undefined
  ): boolean {
    if (!completionIdentity) {
      return false
    }
    if (
      completionIdentity.source === 'hook' &&
      identityScope.hasConsumedIdentity(completionIdentity.identity)
    ) {
      return true
    }
    const previous = identityScope.getLast()
    if (!previous) {
      return false
    }
    if (previous.source === completionIdentity.source) {
      return (
        sameCompletionIdentity(previous.identity, completionIdentity.identity) ||
        (completionIdentity.source === 'hook' &&
          identityScope.consumePendingStampedTailForAgent(
            completionIdentity.agentIdentity,
            completionIdentity.identity
          ))
      )
    }
    return (
      previous.agentIdentity !== null &&
      completionIdentity.agentIdentity !== null &&
      sameAgentIdentity(previous.agentIdentity, completionIdentity.agentIdentity) &&
      !identityScope.previousTurnRetired()
    )
  }

  const refusal = (fresh: boolean) =>
    announce.announceRefusal(fresh && state.requiresFreshWorking, options.isLive, processState)

  const canAnnounceCompletion = (): boolean => refusal(true) === null

  function dispatchCompletion(
    source: CompletionSource,
    title: string,
    optionsOverride: {
      quietedHookDone?: boolean
      terminalIdleConfirmed?: boolean
      agentStatus?: AgentCompletionStatusSnapshot
      completionIdentity?: LastCompletionIdentity | null
      /** Announce only. The pane is still genuinely `working` (Claude background inventory), so the synthetic `done` must not run pane lifecycle. */
      notifyWithoutLifecycle?: boolean
    } = {}
  ): boolean {
    if (source !== 'hook' && state.pendingHookDoneTimer !== null) {
      return false
    }
    if (
      announce.reportHookRefusal(
        source === 'hook' ? options : null,
        'completion',
        refusal(true)
      ) !== null ||
      state.lastCompletedTurn === state.currentTurn
    ) {
      return false
    }
    const now = Date.now()
    const token = completionToken(source)
    if (
      token === state.lastCompletionToken &&
      now - state.lastCompletionAt < COMPLETION_REPLAY_GUARD_MS
    ) {
      return false
    }
    if (completionIdentityAlreadyNotified(optionsOverride.completionIdentity)) {
      return false
    }
    state.lastCompletionToken = token
    state.lastCompletionAt = now
    state.lastCompletedTurn = state.currentTurn
    state.lastCompletionSource = source
    state.workingStatusObserved = false
    if (optionsOverride.completionIdentity) {
      identityScope.setLast(optionsOverride.completionIdentity)
      if (optionsOverride.completionIdentity.lastTurnCompletedAtNotified !== undefined) {
        identityScope.rememberTurnCompletedAt(
          optionsOverride.completionIdentity.lastTurnCompletedAtNotified
        )
      } else {
        identityScope.clearStampedTail()
      }
    }
    if (source === 'hook' && optionsOverride.agentStatus) {
      // Why: a later end on the same done segment (held through main's cooldown) can omit the
      // agent the earlier one named; carry it so the banner and its content keep the agent.
      // Retitle only when the snapshot travels too: without it the dispatcher reads the stored row,
      // and a title naming an agent that row lacks would reject it (losing the id and state).
      const carried = carryHookAgent(state.lastHookCompletionPayload, optionsOverride.agentStatus)
      if (carried !== optionsOverride.agentStatus) {
        optionsOverride = { ...optionsOverride, agentStatus: carried }
        const sendsSnapshot =
          optionsOverride.quietedHookDone === true ||
          optionsOverride.notifyWithoutLifecycle === true ||
          options.usesHookTurnEnds?.(carried) === true
        title = sendsSnapshot ? (carried.agentType ?? title) : title
      }
      state.lastHookCompletionPayload = carried
    }
    if (
      source === 'hook' &&
      optionsOverride.agentStatus &&
      optionsOverride.notifyWithoutLifecycle !== true
    ) {
      options.dispatchHookLifecycle?.(optionsOverride.agentStatus)
    }
    if (optionsOverride.quietedHookDone === true || source === 'process-exit') {
      // Why: confirmed process death is independent completion evidence; keep its provenance so stale hook rows can't veto it later.
      options.dispatchCompletion(title, {
        source,
        quietedHookDone: optionsOverride.quietedHookDone === true,
        ...(optionsOverride.terminalIdleConfirmed === true ? { terminalIdleConfirmed: true } : {}),
        ...(optionsOverride.agentStatus ? { agentStatus: optionsOverride.agentStatus } : {})
      })
    } else if (
      optionsOverride.agentStatus &&
      (optionsOverride.notifyWithoutLifecycle === true ||
        options.usesHookTurnEnds?.(optionsOverride.agentStatus) === true)
    ) {
      // Why: carry the hook's own snapshot; the stored row may be a newer state (a pinned `working`) or too old to lend content.
      options.dispatchCompletion(title, {
        source,
        quietedHookDone: false,
        agentStatus: optionsOverride.agentStatus
      })
    } else {
      options.dispatchCompletion(title)
    }
    return true
  }

  const reportAttentionRefusal = announce.createAttentionRefusalReporter(options)
  const canDispatchAttention = (token: string): boolean =>
    Boolean(options.dispatchAttention) && reportAttentionRefusal(token, refusal(false)) === null

  const quietAttention = createAttentionQuietGate<AgentCompletionStatusSnapshot>({
    readCurrent: options.readCurrentAgentStatus,
    subscribe: options.subscribeCurrentAgentStatus,
    deliver: deliverAttention,
    onHostStop: (deliverNow) => {
      window.addEventListener('pagehide', deliverNow)
      return () => window.removeEventListener('pagehide', deliverNow)
    }
  })

  function deliverAttention(payload: AgentCompletionStatusSnapshot): void {
    const token = hookAttentionToken(payload)
    if (token === state.lastAttentionToken || !canDispatchAttention(token)) {
      return
    }
    state.lastAttentionToken = token
    // Why: the visual "needs input" row is driven by the lifecycle hook, the OS banner by the dispatch below.
    options.dispatchHookLifecycle?.(payload)
    options.dispatchAttention?.(hookCompletionTitle(options, payload), {
      source: 'hook',
      agentStatus: payload
    })
  }

  function dispatchAttention(payload: AgentCompletionStatusSnapshot): void {
    const token = hookAttentionToken(payload)
    if (token === state.lastAttentionToken || !canDispatchAttention(token)) {
      return
    }
    quietAttention.submit(payload)
  }

  function scheduleHookDoneCompletion(title: string, payload: AgentCompletionStatusSnapshot): void {
    // Why: a same-end restatement refreshes the pending banner (reply text, verdict) but can omit
    // the agent; merge so the banner keeps a known agent and takes the newer content.
    const pending = state.pendingHookDonePayload
    if (payload.mainAgent?.limitSwitchRegistered && !pending?.mainAgent?.limitSwitchRegistered) {
      clearPendingHookDone()
      if (identityScope.getLast()?.source === 'title') {
        identityScope.deleteLast()
      }
    }
    const merged = carryHookAgent(pending, mergeSameHookEnd(pending, payload))
    state.pendingHookDoneTitle = merged.agentType ?? title
    state.pendingHookDonePayload = merged
    if (state.pendingHookDoneTimer !== null) {
      return
    }
    // Why: goal/mission agents can report a temporary done between milestones; wait a short quiet window so resumed work can cancel it.
    state.pendingHookDoneTimer = setTimeout(() => {
      state.pendingHookDoneTimer = null
      const pendingTitle = state.pendingHookDoneTitle
      const row = state.pendingHookDonePayload
      const held = row?.state === 'working'
      const pendingPayload = held
        ? { ...row, state: 'done' as const, stateStartedAt: row.turnCompletedAt }
        : row
      state.pendingHookDoneTitle = null
      state.pendingHookDonePayload = null
      if (pendingTitle) {
        const hookIdentity = pendingPayload ? hookCompletionIdentity(pendingPayload) : null
        dispatchCompletion('hook', pendingTitle, {
          quietedHookDone: true,
          notifyWithoutLifecycle: held,
          ...(pendingPayload ? { agentStatus: pendingPayload } : {}),
          ...(hookIdentity
            ? {
                completionIdentity: {
                  source: 'hook',
                  identity: hookIdentity,
                  lastTurnCompletedAtNotified: pendingPayload?.mainAgent?.limitSwitchRegistered
                    ? pendingPayload.turnCompletedAt
                    : undefined,
                  agentIdentity: pendingPayload ? hookCompletionAgentIdentity(pendingPayload) : null
                }
              }
            : {})
        })
      }
    }, agentDoneQuietMs(payload))
  }

  function clearPendingHookDone(): void {
    if (state.pendingHookDoneTimer !== null) {
      clearTimeout(state.pendingHookDoneTimer)
      state.pendingHookDoneTimer = null
    }
    state.pendingHookDoneTitle = null
    state.pendingHookDonePayload = null
  }

  return {
    completionIdentityFor,
    hookCompletionIdentity,
    hookCompletionAgentIdentity,
    doneShouldUseQuietWindow,
    clearPendingHookDone,
    clearQuietAttention: quietAttention.clear,
    leaveQuietAttention: quietAttention.leave,
    dispatchCompletion,
    dispatchAttention,
    scheduleHookDoneCompletion,
    hasPendingHookDone: () => state.pendingHookDoneTimer !== null,
    canAnnounceCompletion
  }
}
