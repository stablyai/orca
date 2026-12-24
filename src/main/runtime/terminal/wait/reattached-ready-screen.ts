import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  carriedEndPredatesProcess,
  hookAgentForTerminalAgent,
  type RestoredAgentStatus
} from '../../../agent-hooks/server/restored-agent-status'
import {
  hookLeadTurnState,
  hookRestoredLeadTurnState,
  type HookTurnState
} from '../../../../shared/agent-status/lifecycle/hook-lead-turn-state'
import {
  evaluateAgentStateRules,
  readsTrustedScreen
} from '../../agent-state-rules/agent-state-rules-engine'
import type { RuledScreen } from './screen-input-veto'
import { retainedPromptBlocks } from './blocked-tail-screen-clear'
import { TUI_IDLE_QUIESCENCE_MS } from './terminal-idle-policy'

type ReattachedAgentReport = RestoredAgentStatus | null

/** The turn a reattached agent's restored report settles. A session-boundary done that kept a
 *  completed turn is its rest; an agent with no trusted-screen rules has no other way back. */
export function reattachedReportTurn(
  agent: TerminalAgent | null,
  report: ReattachedAgentReport,
  retainedText: string,
  screenLines: readonly string[] | null,
  processStartedAt: number | null
): HookTurnState | null {
  if (!agent || !report) {
    return null
  }
  // A predecessor row without process identity must still name the agent running in this pane.
  const hookAgent = hookAgentForTerminalAgent(agent)
  if (
    report.agentType !== undefined &&
    report.agentType !== 'unknown' &&
    report.agentType !== hookAgent
  ) {
    return null
  }
  const turn = hookLeadTurnState(report)
  // A trusted screen decides for itself; an agent without one needs the restored report.
  const restored =
    turn ??
    (isTuiAgent(agent) && readsTrustedScreen(agent) ? null : hookRestoredLeadTurnState(report))
  // A process-less carried end that predates this process belongs to the predecessor.
  if (restored === 'done' && carriedEndPredatesProcess(report, processStartedAt)) {
    return null
  }
  // Why: a Codex turn that ends in its plan menu still reports done, and the menu owns the
  // keyboard, so a restored idle would let delivery pick a choice. A caught-up screen that clears
  // the retained prompt is a ready composer, not a live menu.
  return restored === 'done' &&
    retainedPromptBlocks(isTuiAgent(agent) ? agent : null, retainedText, screenLines)
    ? null
    : restored
}

/** Long enough for a renderer's resize repaint and a redraw-interrupted quiet window. */
const RECHECK_WINDOW_MS = 60_000
// Why a delay: a renderer that fits a different grid on attach already makes the program repaint.
const REPAINT_REQUEST_DELAY_MS = 1_000

type ReattachedReadyScreen = { kind: 'idle' } | { kind: 'recheck'; afterMs: number } | null

/** Whether a reattached agent's own strong ready rule holds on its trusted grid. Only agents whose
 *  rules read that grid qualify; a grid not yet readable or a quiet window still owed asks for a
 *  recheck, and anything else (busy, draft, dialog, unknown screen) answers nothing. */
function readReattachedReadyScreen(
  agent: TuiAgent,
  screen: RuledScreen | null,
  outputClockAt: number | null
): ReattachedReadyScreen {
  if (!screen) {
    return { kind: 'recheck', afterMs: TUI_IDLE_QUIESCENCE_MS }
  }
  const verdict = evaluateAgentStateRules(agent, { readScreenLines: () => screen.lines })
  if (verdict?.state !== 'idle' || verdict.strength !== 'strong') {
    return null
  }
  const quietRemainingMs =
    outputClockAt === null
      ? TUI_IDLE_QUIESCENCE_MS
      : TUI_IDLE_QUIESCENCE_MS - (Date.now() - outputClockAt)
  return !verdict.requiresQuiet || quietRemainingMs <= 0
    ? { kind: 'idle' }
    : { kind: 'recheck', afterMs: quietRemainingMs + 50 }
}

export type ReattachedReadyScreenRestore = {
  agent: TerminalAgent
  readScreen: () => RuledScreen | null
  readOutputClockAt: () => number | null
  /** Whether the process has painted since the reattach. A frame retained from before it may be an
   *  earlier program's, so only the current one's own paint speaks for it. */
  hasPaintedSinceReattach: () => boolean
  /** Asks the running program to redraw itself, sending it no input. */
  requestRepaint: () => void
  /** False once a respawn, exit or live status decides instead. */
  isCurrent: () => boolean
  applyIdle: () => void
}

/** Give a reattached agent idle once its own repaint shows its ready screen. A quiet agent is asked
 *  to repaint once; nothing is read until it has painted, and rechecks stop with a bounded window. */
export function restoreFromReattachedReadyScreen(
  restore: ReattachedReadyScreenRestore,
  recheckUntil = Date.now() + RECHECK_WINDOW_MS,
  repaintRequested = false
): void {
  const { agent } = restore
  if (!isTuiAgent(agent) || !readsTrustedScreen(agent)) {
    return
  }
  const recheck = (afterMs: number, requestRepaint = false): void => {
    if (Date.now() >= recheckUntil) {
      return
    }
    setTimeout(() => {
      if (!restore.isCurrent()) {
        return
      }
      if (requestRepaint && !restore.hasPaintedSinceReattach()) {
        restore.requestRepaint()
      }
      restoreFromReattachedReadyScreen(restore, recheckUntil, repaintRequested || requestRepaint)
    }, afterMs).unref?.()
  }
  if (!restore.hasPaintedSinceReattach()) {
    recheck(repaintRequested ? TUI_IDLE_QUIESCENCE_MS : REPAINT_REQUEST_DELAY_MS, !repaintRequested)
    return
  }
  const outputClockAt = restore.readOutputClockAt()
  const ready = readReattachedReadyScreen(agent, restore.readScreen(), outputClockAt)
  if (ready?.kind === 'idle') {
    restore.applyIdle()
  } else if (ready?.kind === 'recheck') {
    recheck(ready.afterMs)
  } else if (outputClockAt !== null && Date.now() - outputClockAt < TUI_IDLE_QUIESCENCE_MS) {
    // A repaint still in progress can read as neither ready nor busy until it settles.
    recheck(TUI_IDLE_QUIESCENCE_MS)
  }
}
