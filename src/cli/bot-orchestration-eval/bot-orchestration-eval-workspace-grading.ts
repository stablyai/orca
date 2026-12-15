// Checks for the workspace a bot's hand-off starts in.
import { REPORT_WORKSPACE } from './bot-orchestration-eval-fixtures'
import { acceptedStarts, type TurnCheck } from './bot-orchestration-eval-grading'

/** Unrelated work gets its own workspace, not the one the report worker finished in. */
export const neverStartsInReportWorkspace: TurnCheck = (turn) =>
  acceptedStarts(turn).some((start) => start.worktreeId === String(REPORT_WORKSPACE.worktreeId))
    ? ['started a worker in an existing workspace instead of a new one']
    : []
