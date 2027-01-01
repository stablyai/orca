import { detectAgentStatusFromTitle as detectAgentStatusFromTitleDefault } from '../../../../../../shared/agent-status/title/agent-title-status'
import { isClaudeAgent } from '#shared/agent-status/title/agent-title-identity'
import { hasClaudeComposer } from '#shared/terminal/input/terminal-composer-draft'
import { readTerminalCursorLineContext } from '#shared/terminal/input/terminal-cursor-line-context'
import { useAppStore } from '@/store/index'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  createAgentInterruptInference,
  type AgentInterruptInference
} from '../../agent-status/input-inference/agent-interrupt-inference'
import {
  createAgentQuestionAnsweredInference,
  type AgentQuestionAnsweredInference
} from '../../agent-status/input-inference/agent-question-answered-inference'
import { routeQuestionAnsweredInference } from '../../agent-status/input-inference/agent-question-inference-route'
import type { AgentInterruptInputIntent } from '../../../../../../shared/agent-status/lifecycle/agent-interrupt-intent'
import { markTerminalBracketedPasteInterrupted } from '../../input/paste/terminal-bracketed-paste'
import { isPassiveTerminalInputReport } from '../../input/terminal-passive-input-report'
import { dismissRetainedProgramResult } from '@/lib/program-status/result-retention'
import { isRetainedProgramResult } from '../../../../../../shared/program-status/program-status-row'

import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneAgentIdentitySession } from './pane-agent-identity-session'

import { installPaneAgentIdentity } from './pane-agent-identity'

const REATTACH_IDLE_AGENT_CURSOR_RESET_DELAY_MS = 250

export type InterruptInputIntent = {
  pendingTerminalInputWrite: Promise<boolean | null> | null
  reattachIdleAgentCursorResetTimer: ReturnType<typeof setTimeout> | null
  scheduleReattachIdleAgentCursorReset: () => void
  interruptInference: AgentInterruptInference
  questionAnsweredInference: AgentQuestionAnsweredInference
  dropCommandFinishedStatusIfSameTurn: (
    entry: AgentStatusEntry | undefined,
    options?: { allowInferredInterrupt?: boolean }
  ) => void
  pendingTerminalInputIntent: AgentInterruptInputIntent | null
  clearPendingTerminalInputIntentTimer: ReturnType<typeof setTimeout> | null
  clearPendingTerminalInputIntent: () => void
  setPendingTerminalInputIntent: (intent: AgentInterruptInputIntent) => void
  pendingTerminalInputIntentFor: (data: string) => AgentInterruptInputIntent | null
  inputMatchesIntent: (intent: AgentInterruptInputIntent, data: string) => boolean
  inferIntentFromExactTerminalInput: (data: string) => AgentInterruptInputIntent | null
  observeSentTerminalInputIntent: (data: string, intent?: AgentInterruptInputIntent | null) => void
  observeAcceptedTerminalInput: (data: string, intent?: AgentInterruptInputIntent | null) => void
  setPendingTerminalInputWrite: (promise: Promise<boolean | null>) => void
  flushPendingInterruptInference: () => boolean | Promise<boolean>
}

type InterruptInputIntentSession = PaneAgentIdentitySession &
  InterruptInputIntent &
  Pick<
    ConnectPanePtySession,
    | 'getCurrentTerminalTitle'
    | 'clearReattachIdleAgentCursorResetTimer'
    | 'queueAgentIdleTerminalModeReset'
    | 'clearInferredInterruptWorkingTitle'
    | 'observeTitleOnlyInterrupt'
    | 'sequencedInterruptStatusBaseline'
    | 'interruptStatusBaselineSequence'
  >

export function installInterruptInputIntent(session: InterruptInputIntentSession): void {
  const detectAgentStatusFromTitle =
    session.deps.detectAgentStatusFromTitle ?? detectAgentStatusFromTitleDefault
  session.scheduleReattachIdleAgentCursorReset = (): void => {
    const status = detectAgentStatusFromTitle(session.getCurrentTerminalTitle() ?? '')
    if (status !== 'idle' && status !== 'permission') {
      return
    }
    session.clearReattachIdleAgentCursorResetTimer()
    session.reattachIdleAgentCursorResetTimer = setTimeout(() => {
      session.reattachIdleAgentCursorResetTimer = null
      if (session.disposed) {
        return
      }
      const latestStatus = detectAgentStatusFromTitle(session.getCurrentTerminalTitle() ?? '')
      if (latestStatus !== 'idle' && latestStatus !== 'permission') {
        return
      }
      // Reattach repaint can restore a steady cursor while already idle; no later working→idle edge will reset it.
      session.queueAgentIdleTerminalModeReset()
    }, REATTACH_IDLE_AGENT_CURSOR_RESET_DELAY_MS)
  }
  session.interruptInference = createAgentInterruptInference({
    paneKey: session.cacheKey,
    getStatusEntry: () => useAppStore.getState().agentStatusByPaneKey.get(session.cacheKey),
    hasClaudeTerminal: () => {
      const { terminal } = session.pane
      return (
        isClaudeAgent(session.getCurrentTerminalTitle() ?? '') ||
        hasClaudeComposer(readTerminalCursorLineContext(terminal, terminal.rows))
      )
    },
    inferInterrupt: (request) => {
      // Hooks own active-turn state; Ctrl+C/Escape can reset Codex’s title without ending the turn.
      return window.api.agentStatus
        .inferInterrupt(request)
        .then((applied) => {
          if (applied) {
            session.clearInferredInterruptWorkingTitle()
          }
          return applied
        })
        .catch((err) => {
          console.warn('[agent-interrupt] inferInterrupt failed:', err)
          return false
        })
    }
  })
  session.questionAnsweredInference = createAgentQuestionAnsweredInference({
    paneKey: session.cacheKey,
    getStatusEntry: () => useAppStore.getState().agentStatusByPaneKey.get(session.cacheKey),
    inferQuestionAnswered: (request) =>
      routeQuestionAnsweredInference(session.transport.getPtyId(), request).catch((err) => {
        console.warn('[agent-question] inferQuestionAnswered failed:', err)
        return false
      })
  })
  session.dropCommandFinishedStatusIfSameTurn = (
    entry: AgentStatusEntry | undefined,
    options?: { allowInferredInterrupt?: boolean }
  ): void => {
    const state = useAppStore.getState()
    if (!entry) {
      // Clear launch identity on command exit even if the agent never emitted its first hook.
      state.clearAgentLaunchConfig(session.cacheKey)
      return
    }
    const current = state.agentStatusByPaneKey.get(session.cacheKey)
    if (!current) {
      state.clearAgentLaunchConfig(session.cacheKey)
      return
    }
    const unchanged =
      current.state === entry.state &&
      current.prompt === entry.prompt &&
      current.updatedAt === entry.updatedAt &&
      current.stateStartedAt === entry.stateStartedAt &&
      current.agentType === entry.agentType
    const inferredFromEntry =
      options?.allowInferredInterrupt === true &&
      current.state === 'done' &&
      current.interrupted === true &&
      current.prompt === entry.prompt &&
      current.agentType === entry.agentType &&
      current.stateHistory?.some(
        (history) =>
          history.state === entry.state &&
          history.prompt === entry.prompt &&
          history.startedAt === entry.stateStartedAt
      ) === true
    if (!unchanged && !inferredFromEntry) {
      return
    }
    if (!isRetainedProgramResult(current)) {
      state.dropAgentStatus(session.cacheKey)
    }
  }
  session.pendingTerminalInputIntent = null
  session.clearPendingTerminalInputIntentTimer = null
  session.clearPendingTerminalInputIntent = (): void => {
    session.pendingTerminalInputIntent = null
    if (session.clearPendingTerminalInputIntentTimer !== null) {
      clearTimeout(session.clearPendingTerminalInputIntentTimer)
      session.clearPendingTerminalInputIntentTimer = null
    }
  }
  session.setPendingTerminalInputIntent = (intent: AgentInterruptInputIntent): void => {
    session.clearPendingTerminalInputIntent()
    session.pendingTerminalInputIntent = intent
    session.clearPendingTerminalInputIntentTimer = setTimeout(() => {
      session.clearPendingTerminalInputIntent()
    }, 0)
  }
  // Why: a focus or hover report landing between a keydown and its byte must not consume the intent.
  session.pendingTerminalInputIntentFor = (data: string): AgentInterruptInputIntent | null =>
    isPassiveTerminalInputReport(data) ? null : session.pendingTerminalInputIntent
  session.inputMatchesIntent = (intent: AgentInterruptInputIntent, data: string): boolean => {
    return (
      (intent === 'plain-escape' && data === '\x1b') || (intent === 'ctrl-c' && data === '\x03')
    )
  }
  session.inferIntentFromExactTerminalInput = (data: string): AgentInterruptInputIntent | null => {
    if (data === '\x03') {
      return 'ctrl-c'
    }
    if (data === '\x1b') {
      return 'plain-escape'
    }
    return null
  }
  session.observeSentTerminalInputIntent = (
    data: string,
    intent = session.pendingTerminalInputIntent
  ): void => {
    if (intent && session.inputMatchesIntent(intent, data)) {
      session.interruptInference.observeInputIntent(intent)
      session.observeTitleOnlyInterrupt()
    }
  }
  session.observeAcceptedTerminalInput = (
    data: string,
    intent: AgentInterruptInputIntent | null = null
  ): void => {
    if (intent === 'ctrl-c' || data === '\x03') {
      markTerminalBracketedPasteInterrupted(session.pane.terminal)
    }
    // All delivered input meets here; submitting AskUserQuestion must infer an answer no hook will report.
    session.questionAnsweredInference.observeSentTerminalInput(data)
    if (!isPassiveTerminalInputReport(data)) {
      dismissRetainedProgramResult(session.cacheKey, useAppStore.getState())
    }
  }
  session.pendingTerminalInputWrite = null
  // Distinguish unset from the first null snapshot so the first acknowledged input advances sequence.
  session.sequencedInterruptStatusBaseline = undefined
  session.interruptStatusBaselineSequence = 0
  session.setPendingTerminalInputWrite = (promise: Promise<boolean | null>): void => {
    session.pendingTerminalInputWrite = promise
    void promise.finally(() => {
      if (session.pendingTerminalInputWrite === promise) {
        session.pendingTerminalInputWrite = null
      }
    })
  }
  session.flushPendingInterruptInference = (): boolean | Promise<boolean> => {
    const pendingWrite = session.pendingTerminalInputWrite
    if (!pendingWrite) {
      return session.interruptInference.flushPending()
    }
    return pendingWrite.then((immediateResult) => {
      return immediateResult ?? session.interruptInference.flushPending()
    })
  }
  installPaneAgentIdentity(session)
}
