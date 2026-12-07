import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { selectFreshExplicitAgentStatus } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import {
  hasAntigravityWorkingComposerBox,
  isAntigravityScreenInputVeto
} from '../wait/antigravity-readiness-screen'

/** The main agent's turn start from its fresh hook row: null with no row about this turn, false when
 *  a row since the turn began says it is not working, or when hook-only Antigravity has no working hook. */
export function selectTurnStopHookStart(args: {
  handle: string
  paneKey: string
  turnStartedAt: number | null
  hookOnlyAntigravity: boolean
  rawRows: readonly AgentStatusIpcPayload[]
}): number | null | false {
  const { handle, paneKey, turnStartedAt, hookOnlyAntigravity, rawRows } = args
  if (!hookOnlyAntigravity && turnStartedAt === null) {
    return false
  }
  const hookRows = hookOnlyAntigravity
    ? rawRows.filter((row) => row.agentType === 'antigravity')
    : rawRows
  const hook = selectFreshExplicitAgentStatus({ handles: [handle], paneKeys: [paneKey], hookRows })
  if (hook?.status === 'working' && hook.mainAgentWorkingStartedAt !== null) {
    return hook.mainAgentWorkingStartedAt
  }
  return !hookOnlyAntigravity && (!hook || hook.updatedAt < turnStartedAt!) ? null : false
}

/** Screen gate for Antigravity turn stops: allows 1-chunk lag while arming (never mid DEC 2026 frame)
 *  and hook-only pending/unsettled verdicts, while requiring a working composer and clear veto check. */
export function refusesAntigravityTurnStopScreen(args: {
  refusalKind: string | null
  caughtUpLines: readonly string[] | null
  ruledLines: readonly string[] | null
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
  const lines = args.caughtUpLines ?? (lagBypass ? args.ruledLines : null)
  return (
    !lines ||
    !hasAntigravityWorkingComposerBox(lines) ||
    (hookOnlyUnsettled && isAntigravityScreenInputVeto({ lines, alternateScreen: false }))
  )
}
