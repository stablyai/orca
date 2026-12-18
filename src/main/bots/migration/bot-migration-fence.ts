// Migration fencing helpers and active-work quiescence detection for cross-computer bot moves.
import type { Bot } from '../../../shared/bot-types'
import type { BotMigrationQuiescenceBlocker } from '../../../shared/bots/bot-migration'
import { isFinalAutomationRunStatus } from '../../../shared/automations/history/automation-run'
import { structuredAgentSessionPayloadFingerprint } from '../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { collectBotSessionIds } from '../../runtime/rpc/methods/bots-delete-cleanup'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { BotLookAroundStore } from '../bot-look-around-store'
import { resolveMigrationBotWorkStore, type MigrationHostRuntime } from './bot-migration-host-info'

export class BotMigrationFencedError extends Error {
  readonly code = 'bot_migration_fenced' as const
  constructor(message: string) {
    super(message)
    this.name = 'BotMigrationFencedError'
  }
}

/** True whenever this host's copy of `bot` is paused/locked due to an in-flight, uncertain, or retired move. */
export function isBotMoveFenced(bot: Pick<Bot, 'move'> | null | undefined): boolean {
  return Boolean(bot?.move && bot.move.phase !== 'moved-here')
}

export function isBotSourceRetired(bot: Pick<Bot, 'move'> | null | undefined): boolean {
  return bot?.move?.phase === 'moved'
}

export function assertBotDeletableForMove(
  bot: Pick<Bot, 'id' | 'name' | 'move'>,
  allowFencedDelete?: boolean
): void {
  if (!allowFencedDelete && isBotMoveFenced(bot)) {
    assertBotNotMoveFenced(bot)
  }
}

/** Throws if `bot` is fenced by migration so mutating RPCs and executions cannot run concurrently. */
export function assertBotNotMoveFenced(
  bot: (Pick<Bot, 'id'> & Partial<Pick<Bot, 'name' | 'move'>>) | null | undefined
): void {
  if (!bot?.move || bot.move.phase === 'moved-here') {
    return
  }
  const botLabel = bot.name ?? bot.id
  const peer = bot.move.peerComputerName
  if (bot.move.phase === 'moved') {
    throw new BotMigrationFencedError(
      `${botLabel} moved to ${peer} and is retired on this computer. Manage it on ${peer} or remove this copy after confirming.`
    )
  }
  if (bot.move.phase === 'confirming') {
    throw new BotMigrationFencedError(
      `${botLabel} is awaiting final move confirmation before unlocking on this computer.`
    )
  }
  if (bot.move.phase === 'uncertain') {
    throw new BotMigrationFencedError(
      `${botLabel} has an unfinished move with ${peer}. Use Finish move or Restore original first.`
    )
  }
  throw new BotMigrationFencedError(
    `${botLabel} is currently paused for a move to ${peer}. Abort the move to resume editing here.`
  )
}

export type QuiescenceRuntime = Pick<MigrationHostRuntime, 'botMigration' | 'botWorkStore'> & {
  listAutomations: () => readonly Automation[]
  listAutomationRuns: () => readonly AutomationRun[]
  lookAround: { get: (botId: string) => ReturnType<BotLookAroundStore['get']> }
  cancelAutomationRun?: (automationId: string, runId: string) => Promise<unknown>
}

export async function collectBotQuiescenceBlockers(
  runtime: QuiescenceRuntime,
  bot: Bot
): Promise<BotMigrationQuiescenceBlocker[]> {
  const blockers: BotMigrationQuiescenceBlocker[] = []

  // 1. Active structured chat turns and owed sends.
  const host = getStructuredAgentSessionHost()
  const sessionIds = collectBotSessionIds(bot)
  if (host) {
    for (const sessionId of sessionIds) {
      let work: Awaited<ReturnType<typeof host.currentWorkAtRest>> | undefined
      try {
        work = await host.currentWorkAtRest(sessionId)
      } catch {
        blockers.push({
          kind: 'active-turn',
          id: sessionId,
          label: `Unable to verify idle chat (${sessionId.slice(0, 8)})`
        })
        continue
      }
      if (!work) {
        continue
      }
      if (work.working()) {
        blockers.push({
          kind: 'active-turn',
          id: sessionId,
          label: `Active chat turn (${sessionId.slice(0, 8)})`
        })
      }
      if (work.owesAnySend()) {
        blockers.push({
          kind: 'queued-turn',
          id: sessionId,
          label: `Queued message in chat (${sessionId.slice(0, 8)})`
        })
      }
    }
  }

  // 2. Non-final automation runs targeting this bot.
  const botAutomations = runtime
    .listAutomations()
    .filter((automation) => automation.bot?.botId === bot.id)
  const autoNameById = new Map(botAutomations.map((automation) => [automation.id, automation.name]))
  for (const run of runtime.listAutomationRuns()) {
    if (autoNameById.has(run.automationId) && !isFinalAutomationRunStatus(run.status)) {
      blockers.push({
        kind: 'active-automation',
        id: run.id,
        label: `Running automation (${autoNameById.get(run.automationId) ?? run.automationId})`
      })
    }
  }

  // 3. Running background workers linked to this bot in bot_work.
  try {
    const liveWorkers = await resolveMigrationBotWorkStore(runtime).liveRows(bot.id)
    for (const worker of liveWorkers) {
      blockers.push({
        kind: 'running-worker',
        id: worker.taskId,
        label: `Linked worker (${worker.taskId})`
      })
    }
  } catch {
    blockers.push({
      kind: 'running-worker',
      id: bot.id,
      label: 'Unable to verify background workers in bot_work'
    })
  }

  // 4. Open Look-around or Tidy-up runs without endedAt.
  const lookState = runtime.lookAround.get(bot.id)
  for (const run of lookState.runs) {
    if (run.endedAt === undefined) {
      blockers.push({
        kind: 'look-around',
        id: run.sessionId,
        label: 'Look around run in progress'
      })
    }
  }
  for (const run of lookState.tidyUp?.runs ?? []) {
    if (run.endedAt === undefined) {
      blockers.push({
        kind: 'tidy-up',
        id: run.sessionId,
        label: 'Memory tidy-up run in progress'
      })
    }
  }

  return blockers
}

export async function stopBotActiveWorkForMove(
  runtime: QuiescenceRuntime,
  bot: Bot
): Promise<BotMigrationQuiescenceBlocker[]> {
  const host = getStructuredAgentSessionHost()
  const sessionIds = collectBotSessionIds(bot)
  if (host) {
    const caller = { callerKey: 'bot-migration' }
    for (const sessionId of sessionIds) {
      const work = await host.currentWorkAtRest(sessionId).catch(() => null)
      if (work?.working()) {
        await host
          .cancel(caller, {
            envelope: {
              sessionId,
              clientOperationId: `move-stop:${bot.id}:${Date.now()}`,
              expectedRuntimeFence: work.liveFence,
              payloadFingerprint: structuredAgentSessionPayloadFingerprint({
                method: 'agentSession.cancel',
                sessionId,
                fields: {}
              })
            }
          })
          .catch(() => {})
      }
      await host.releaseIdleSession(sessionId, true).catch(() => {})
    }
  }
  const botAutomationIds = new Set(
    runtime
      .listAutomations()
      .filter((automation) => automation.bot?.botId === bot.id)
      .map((automation) => automation.id)
  )
  if (runtime.cancelAutomationRun) {
    for (const run of runtime.listAutomationRuns()) {
      if (botAutomationIds.has(run.automationId) && !isFinalAutomationRunStatus(run.status)) {
        await runtime.cancelAutomationRun(run.automationId, run.id).catch(() => {})
      }
    }
  }
  return collectBotQuiescenceBlockers(runtime, bot)
}
