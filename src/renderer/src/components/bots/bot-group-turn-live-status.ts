import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  botGroupTurnHasSavedEnd,
  type BotGroupThreadNode,
  type BotGroupThreadRoot,
  type BotGroupTurn
} from '../../../../shared/bots/bot-group'
import {
  sessionWorkerIsRunning,
  type OrchestrationSessionWorker
} from '../../../../shared/orchestration-session-workers'
import type { BotGroupSession } from './BotGroupSessionReader'

export type BotGroupTurnSession = Pick<BotGroupSession, 'groupTurnItems'> &
  Partial<Pick<BotGroupSession, 'submissions' | 'queuedMessages' | 'subagentRoster' | 'hostWork'>>

const NO_WORKERS: readonly OrchestrationSessionWorker[] = []

export type BotGroupBranchLiveActivity = {
  hasActivity: boolean
  runningTurns: number
  waitingWorkerCount: number
}

export const EMPTY_BRANCH_LIVE_ACTIVITY: BotGroupBranchLiveActivity = {
  hasActivity: false,
  runningTurns: 0,
  waitingWorkerCount: 0
}

/** Whether the resident bot is actively executing this turn right now. */
export function isBotGroupTurnRunning(
  turn: BotGroupTurn,
  session: Pick<BotGroupSession, 'groupTurnItems'> | undefined,
  journalItems?: readonly AgentJournalRenderItem[]
): boolean {
  if (botGroupTurnHasSavedEnd(turn) || turn.revoked) {
    return false
  }
  const items =
    journalItems ??
    turn.frozenItems ??
    session?.groupTurnItems(turn.operationId, turn.workerDispatchIds) ??
    []
  const canonical = items.find((item) => item.body.kind === 'turn')
  return canonical?.body.kind === 'turn' && canonical.body.state === 'running'
}

/** Live, unsettled background workers associated with `turn.workerDispatchIds`, in dispatch order. */
export function activeWorkersForBotGroupTurn(
  turn: Pick<BotGroupTurn, 'workerDispatchIds' | 'revoked'>,
  workersByDispatchId: ReadonlyMap<string, OrchestrationSessionWorker> | undefined
): readonly OrchestrationSessionWorker[] {
  if (turn.revoked || !turn.workerDispatchIds?.length || !workersByDispatchId?.size) {
    return NO_WORKERS
  }
  const seen = new Set<string>()
  const active: OrchestrationSessionWorker[] = []
  for (const dispatchId of turn.workerDispatchIds) {
    if (seen.has(dispatchId)) {
      continue
    }
    seen.add(dispatchId)
    const worker = workersByDispatchId.get(dispatchId)
    if (worker && sessionWorkerIsRunning(worker)) {
      active.push(worker)
    }
  }
  return active.length > 0 ? active : NO_WORKERS
}

/** Bottom-up rollup of active resident bot turns and unsettled workers for every branch in the forest. */
export function collectBotGroupThreadLiveActivity(
  forest: readonly BotGroupThreadRoot[],
  sessions: ReadonlyMap<string, Pick<BotGroupSession, 'groupTurnItems'>>,
  workersByDispatchId: ReadonlyMap<string, OrchestrationSessionWorker> | undefined
): ReadonlyMap<string, BotGroupBranchLiveActivity> {
  const byNodeId = new Map<string, BotGroupBranchLiveActivity>()

  const visit = (
    node: BotGroupThreadNode
  ): { runningTurns: number; waitingWorkerIds: Set<string> } => {
    let runningTurns = 0
    const waitingWorkerIds = new Set<string>()

    if (node.kind === 'turn') {
      const running = isBotGroupTurnRunning(node.turn, sessions.get(node.turn.sessionId))
      if (running) {
        runningTurns += 1
      } else {
        for (const worker of activeWorkersForBotGroupTurn(node.turn, workersByDispatchId)) {
          waitingWorkerIds.add(worker.dispatchId)
        }
      }
    }

    for (const child of node.children) {
      const childRollup = visit(child)
      runningTurns += childRollup.runningTurns
      for (const dispatchId of childRollup.waitingWorkerIds) {
        waitingWorkerIds.add(dispatchId)
      }
    }

    const waitingWorkerCount = waitingWorkerIds.size
    byNodeId.set(node.id, {
      hasActivity: runningTurns > 0 || waitingWorkerCount > 0,
      runningTurns,
      waitingWorkerCount
    })
    return { runningTurns, waitingWorkerIds }
  }

  for (const root of forest) {
    visit(root)
  }

  return byNodeId
}
