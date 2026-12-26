import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { mainAgentState } from '../../../../shared/agent-status/lifecycle/main-agent-status'
import {
  selectFreshExplicitAgentStatus,
  selectFreshExplicitAgentStatusRow
} from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { hasAntigravityWorkingComposerBox } from '../wait/antigravity-readiness-screen'

/** The main agent's turn start from its fresh hook row: null with no row about this turn, false when
 *  a row since the turn began says it is not working, or when hook-only Antigravity has no turn start. */
export function selectTurnStopHookStart(args: {
  handle: string
  paneKey: string
  turnStartedAt: number | null
  hookOnlyAntigravity: boolean
  rawRows: readonly AgentStatusIpcPayload[]
}): number | null | false {
  const { handle, paneKey, turnStartedAt, hookOnlyAntigravity, rawRows } = args
  if (hookOnlyAntigravity) {
    const hookRows = rawRows.filter((row) => row.agentType === 'antigravity')
    const row = selectFreshExplicitAgentStatusRow({
      handles: [handle],
      paneKeys: [paneKey],
      hookRows
    })
    return row &&
      row.state === 'working' &&
      mainAgentState(row) === 'working' &&
      typeof row.turnStartedAt === 'number' &&
      Number.isFinite(row.turnStartedAt) &&
      row.turnStartedAt > 0
      ? // Work resumed after an answered question starts after that input.
        Math.max(row.turnStartedAt, row.stateStartedAt)
      : false
  }
  if (turnStartedAt === null) {
    return false
  }
  const hook = selectFreshExplicitAgentStatus({
    handles: [handle],
    paneKeys: [paneKey],
    hookRows: rawRows
  })
  if (hook?.status === 'working' && hook.mainAgentWorkingStartedAt !== null) {
    return hook.mainAgentWorkingStartedAt
  }
  return !hook || hook.updatedAt < turnStartedAt ? null : false
}

/** Screen gate for Antigravity turn stops: allows 1-chunk lag while arming (never mid DEC 2026 frame)
 *  and hook-only unsettled verdicts, while requiring a working composer. */
export function refusesAntigravityTurnStopScreen(args: {
  refusalKind: string | null
  caughtUpLines: readonly string[] | null
  readRuledLines: () => readonly string[] | null
  isSynchronizedOutput: boolean
  hookOnly: boolean
  requireCaughtUpScreen: boolean
}): boolean {
  const unsettled = args.refusalKind === 'unsettled'
  const lagBypass =
    !args.requireCaughtUpScreen &&
    args.caughtUpLines === null &&
    unsettled &&
    !args.isSynchronizedOutput
  const hookOnlyUnsettled = args.caughtUpLines !== null && unsettled && args.hookOnly
  if (args.refusalKind !== null && !lagBypass && !hookOnlyUnsettled) {
    return true
  }
  const lines = args.caughtUpLines ?? (lagBypass ? args.readRuledLines() : null)
  return !lines || !hasAntigravityWorkingComposerBox(lines)
}
