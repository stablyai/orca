import type { Automation } from '../../shared/automations/automation-definition'
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '../../shared/automations/history/automation-run'
import type { Bot } from '../../shared/bot-types'
import { botHomes } from '../../shared/bots/bot-home-of'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  conversationRecordReader,
  resolveLineageRunningSession
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'
import { automationRunOperationId } from './launch/automation-run-operation'

export type DeletedAutomationQueueTargets = {
  sessionIds: string[]
  runMessageIds: ReadonlySet<string>
}

export type DeletedAutomationQueueWithdrawalHost = {
  deps: { store: Parameters<typeof conversationRecordReader>[0] & { readOnly?: boolean } }
  withdrawQueuedAutomationRuns(
    sessionId: string,
    automationId: string,
    runMessageIds?: ReadonlySet<string>
  ): Promise<readonly string[]>
}

/** Snapshots the sessions and deterministic run message IDs that could still hold waiting cards
 *  for a bot automation before deletion removes its definition and run history. */
export function captureDeletedAutomationQueueTargets(input: {
  automation: Pick<Automation, 'bot'> | undefined
  runs: readonly Pick<
    AutomationRun,
    'id' | 'createdAt' | 'status' | 'sessionKind' | 'chatSessionId'
  >[]
  bots: readonly Pick<Bot, 'id' | 'chatSessionId' | 'shares'>[]
}): DeletedAutomationQueueTargets | null {
  const { automation, runs, bots } = input
  if (!automation?.bot) {
    return null
  }
  const sessionIds = new Set<string>()
  const runMessageIds = new Set<string>()
  const bot = bots.find((entry) => entry.id === automation.bot?.botId)
  if (bot) {
    for (const home of botHomes(bot)) {
      sessionIds.add(home.sessionId)
    }
  }
  if (automation.bot.chat?.sessionId) {
    sessionIds.add(automation.bot.chat.sessionId)
  }
  for (const run of runs) {
    if (automation.bot.runsIn !== 'chat' && isFinalAutomationRunStatus(run.status)) {
      continue
    }
    runMessageIds.add(automationRunOperationId(run, 'run-message'))
    if (run.sessionKind === 'chat' && run.chatSessionId) {
      sessionIds.add(run.chatSessionId)
    }
  }
  return sessionIds.size === 0 ? null : { sessionIds: [...sessionIds], runMessageIds }
}

/** Best-effort withdrawal across captured sessions and their /clear lineage successors. */
export async function withdrawDeletedAutomationQueuedCards(
  automationId: string,
  targets: DeletedAutomationQueueTargets,
  deps: {
    getHost?: () => DeletedAutomationQueueWithdrawalHost | null | undefined
    ensureHost?: () => Promise<unknown>
  } = {}
): Promise<string[]> {
  const readHost = deps.getHost ?? getStructuredAgentSessionHost
  let host = readHost()
  if (!host && !isHostShuttingDown() && deps.ensureHost) {
    await deps.ensureHost().catch(() => undefined)
    host = readHost()
  }
  if (!host || host.deps.store.readOnly) {
    return []
  }
  const reader = conversationRecordReader(host.deps.store)
  const expanded = new Set<string>()
  for (const sessionId of targets.sessionIds) {
    for (const id of resolveLineageRunningSession(reader, sessionId).lineage) {
      expanded.add(id)
    }
  }
  const withdrawn: string[] = []
  for (const sessionId of expanded) {
    try {
      withdrawn.push(
        ...(await host.withdrawQueuedAutomationRuns(sessionId, automationId, targets.runMessageIds))
      )
    } catch (error) {
      console.warn('[automations] could not withdraw queued cards for deleted automation', {
        automationId,
        sessionId,
        error
      })
    }
  }
  return withdrawn
}
