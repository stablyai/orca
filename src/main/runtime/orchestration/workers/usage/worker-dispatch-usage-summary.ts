// What main reads about worker Dispatch usage; the SQLite reads stay in worker-dispatch-usage.ts,
// which only the orchestration reader thread loads.

import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import {
  promptCacheTokens,
  summarizePromptCache,
  type PromptCacheSummary
} from '#shared/agent-usage/prompt-cache/prompt-cache-stats'
import { WORKER_AWAITING_AGENT_STAGE } from '../../db/worker-dispatch/worker-awaiting-agent-stage'

/** What one settled Dispatch cost, as its row stores it. */
export type WorkerDispatchUsage = {
  /** The agent the worker started with; null when the Dispatch was not a local worker's. */
  agent: string | null
  /** The worker's session had served an earlier Dispatch, so this one continued it. */
  resumed: boolean
  usage: AutomationRunUsage
}

export type WorkerDispatchAwaitingUsage = {
  id: string
  agent: string | null
  worktreeId: string | null
  orcaSessionId: string | null
  /** A chat or terminal took the Dispatch and got its brief; a start that failed before that ran no agent. */
  bound: boolean
  /** It ran on this machine (or its WSL); a remote host's usage logs are not read here. */
  local: boolean
  /** The paired server it ran on, which reads its usage logs for this host. */
  environmentId: string | null
  resumed: boolean
  /** When a later Dispatch to the same chat or terminal was created; its turns are not this
   *  Dispatch's. Null when none was. */
  nextStartedAt: number | null
  /** When the chat's next Dispatch turn after this one began, whichever was sent first; null when none did. */
  nextTurnStartedAt: number | null
  /** That later Dispatch has no turn of its own yet, or joined a running one, so its responses may be in this window. */
  nextTurnUnknown: boolean
  startedAt: number | null
  /** When this Dispatch's own turn began in its chat, after any wait in the queue; null when it never
   *  did, when its task joined a running turn, and on rows from before it was stored. */
  turnStartedAt: number | null
  completedAt: number | null
}

/** Rows are recorded after settling, so the agent's usage log has its last turn (#30337) and the
 *  responses after its report are in. */
export const SETTLE_DELAY_MS = 90_000
/** When a usage scan must have started to hold a settled Dispatch's last turn. */
export const settledScanFloor = (completedAt: number | null): number | null =>
  completedAt === null ? null : completedAt + SETTLE_DELAY_MS
/** How long after a Dispatch ends a whole-session meter still takes the session as its. */
export const SESSION_METER_TAIL_MS = 5 * 60_000

/** Start stages before Orca types the brief. A never-ready start keeps its terminal, bound so it can
 *  be released, but its agent never ran. */
export const BEFORE_BRIEF_STAGES = [
  'terminal_creating',
  'terminal_create',
  'terminal_readying',
  'setup_start',
  'setup_failed',
  'setup_settled',
  'setup_wait',
  WORKER_AWAITING_AGENT_STAGE,
  'agent_readiness'
]

/** Hit rates per agent; Dispatches of no local worker are left out. */
export function summarizeWorkerPromptCache(
  recorded: readonly WorkerDispatchUsage[]
): { agent: string; summary: PromptCacheSummary }[] {
  const byAgent = new Map<string, WorkerDispatchUsage[]>()
  for (const entry of recorded) {
    if (!entry.agent) {
      continue
    }
    const runs = byAgent.get(entry.agent)
    if (runs) {
      runs.push(entry)
    } else {
      byAgent.set(entry.agent, [entry])
    }
  }
  return [...byAgent].map(([agent, runs]) => ({
    agent,
    summary: summarizePromptCache(
      runs.map(({ resumed, usage }) => ({
        resumed,
        tokens: usage.status === 'known' ? promptCacheTokens(usage) : null
      }))
    )
  }))
}
