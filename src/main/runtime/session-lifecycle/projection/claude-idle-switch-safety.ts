import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { agentTurnEndedUncleanly } from '../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import { readTerminalComposerTypedText } from '../../../../shared/terminal/input/terminal-composer-draft'
import { isAgentPaneIdlePhase } from './automatic-pane-move'
import type {
  RuntimeHeadlessTerminal,
  RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'

const SETTLED_DISPATCH_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'failed',
  'circuit_broken'
])

export type ClaudeIdleSwitchSafetyInput = {
  row: AgentStatusIpcPayload | undefined
  sessionId: string
  terminalHandle: string | undefined
  phase: AgentPhase
  shownRemotely: boolean
  hasActiveDispatch: boolean
  lastDrivingInputAt: number | null
  heldMailNoticeAt: number | null
  processStartedAt: number | null
  hasComposerDraft: boolean
  screenHydrationPending: boolean
}

export type ClaudeIdleSwitchRuntimeHost = {
  getAgentStatusRowsForPane: (paneKey: string) => readonly AgentStatusIpcPayload[]
  agentTransitions: { phaseOf: (paneKey: string) => AgentPhase }
  terminalRunFacts: {
    readLastDrivingInputAt: (ptyId: string) => number | null
    readHeldMailNoticeAt: (ptyId: string) => number | null
    readProcessStartedAt: (ptyId: string, incarnationId?: string | null) => number | null
  }
}

export type ClaudeIdleSwitchPaneContext = {
  recordedPaneKey: string | null
  terminalHandle: string | undefined
  shownRemotely: boolean
  headlessTerminal: RuntimeHeadlessTerminal | null
  isKnownUnattachedLocalDaemonPty: boolean
  orchestrationDb: {
    hasAnyDispatchContexts: () => boolean
    getActiveDispatchForIdentity: (handle: string, paneKey?: string) => unknown
  } | null
}

function latestFiniteInput(a: number | null, b: number | null): number | null {
  const aValid = a !== null && Number.isFinite(a)
  const bValid = b !== null && Number.isFinite(b)
  if (aValid && bValid) {
    return Math.max(a, b)
  }
  return aValid ? a : bValid ? b : null
}

/** Fail-closed idle gate for Ask auto-restarts: mirrors renderer partitionSafeSwitchSessions plus
 *  main-process provenance, dispatch, remote-viewer, and composer-draft checks. */
export function isClaudePaneSafeForIdleSwitch(input: ClaudeIdleSwitchSafetyInput): boolean {
  const { row } = input
  if (!row || row.agentType !== 'claude') {
    return false
  }
  if (row.structuredHost || row.executionHost === 'shared') {
    return false
  }
  if (row.isReplay === true || row.restoredUnconfirmed === true) {
    return false
  }
  if (row.observation?.origin !== 'hook' || row.observation.kind !== 'transition') {
    return false
  }
  if (row.providerSession?.id !== input.sessionId) {
    return false
  }
  if (
    row.terminalHandle !== undefined &&
    input.terminalHandle !== undefined &&
    row.terminalHandle !== input.terminalHandle
  ) {
    return false
  }
  if (
    row.providerSessionOnly === true &&
    (!row.terminalHandle || row.terminalHandle !== input.terminalHandle)
  ) {
    return false
  }
  if (
    input.processStartedAt !== null &&
    (row.receivedAt < input.processStartedAt ||
      (row.providerSessionOnly === true && row.stateStartedAt < input.processStartedAt))
  ) {
    return false
  }
  if (
    row.state !== 'done' ||
    (row.mainAgent !== undefined && row.mainAgent.state !== 'done') ||
    agentTurnEndedUncleanly(row) ||
    !isAgentPaneIdlePhase(input.phase)
  ) {
    return false
  }
  if (
    row.subagents?.length ||
    row.backgroundCommands?.length ||
    row.claudeTaskWakeupPending !== undefined ||
    row.interactivePrompt
  ) {
    return false
  }
  if (
    input.hasActiveDispatch ||
    (row.orchestration && !SETTLED_DISPATCH_STATUSES.has(row.orchestration.dispatchStatus ?? ''))
  ) {
    return false
  }
  if (input.shownRemotely || input.hasComposerDraft) {
    return false
  }
  const lastInputAt = latestFiniteInput(input.lastDrivingInputAt, input.heldMailNoticeAt)
  if (lastInputAt !== null) {
    if (
      row.turnStartedAt === undefined ||
      lastInputAt >= row.turnStartedAt ||
      lastInputAt >= row.stateStartedAt
    ) {
      return false
    }
  } else if (input.processStartedAt === null && input.screenHydrationPending) {
    return false
  }
  return true
}

/** Collects main-process facts for one unheld Claude pane and runs the fail-closed idle gate. */
export function isRuntimeClaudePaneSafeForIdleSwitch(
  host: ClaudeIdleSwitchRuntimeHost,
  context: ClaudeIdleSwitchPaneContext,
  pty: RuntimePtyWorktreeRecord,
  sessionId: string
): boolean {
  const { recordedPaneKey, terminalHandle, headlessTerminal, orchestrationDb } = context
  if (!recordedPaneKey) {
    return false
  }
  const ptyId = pty.ptyId
  const row = host
    .getAgentStatusRowsForPane(recordedPaneKey)
    .find((candidate) => candidate.agentType === 'claude')
  const hasActiveDispatch =
    terminalHandle !== undefined &&
    orchestrationDb !== null &&
    orchestrationDb.hasAnyDispatchContexts() &&
    orchestrationDb.getActiveDispatchForIdentity(terminalHandle, recordedPaneKey) !== undefined
  const hasComposerDraft =
    headlessTerminal !== null &&
    Boolean(readTerminalComposerTypedText(headlessTerminal.emulator.getCursorLineContext()))
  const screenHydrationPending =
    headlessTerminal === null && context.isKnownUnattachedLocalDaemonPty
  return isClaudePaneSafeForIdleSwitch({
    row,
    sessionId,
    terminalHandle,
    phase: host.agentTransitions.phaseOf(recordedPaneKey),
    shownRemotely: context.shownRemotely,
    hasActiveDispatch,
    lastDrivingInputAt: host.terminalRunFacts.readLastDrivingInputAt(ptyId),
    heldMailNoticeAt: host.terminalRunFacts.readHeldMailNoticeAt(ptyId),
    processStartedAt: host.terminalRunFacts.readProcessStartedAt(ptyId, pty.incarnationId),
    hasComposerDraft,
    screenHydrationPending
  })
}
