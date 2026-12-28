import type { AgentJournalBotUsageOwner } from '#shared/agent-session/journal/agent-journal-bot-usage-owner'
import type {
  AgentSessionExecutionLocation,
  AgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-record'
import { createBotLookupIndex } from '#shared/bots/core/bot-lookup-index'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeBots } from './agent-session/runtime-bots-contract'
import { botBudgetSessionSources } from './bot-budget-session-sources'
import type { RuntimeOrchestration } from './orchestration/runtime-orchestration-contract'
import { resolveStructuredWorkerIdentityForSession } from './orchestration/terminal-authority/structured-sessions/structured-worker-authority'

/** Whose budget a chat's work counts against, read as each message is admitted. */
export function botBudgetUsageOwnerReader({
  bots,
  orchestration
}: {
  bots: Pick<RuntimeBots, 'wiredBots' | 'lookAround'>
  orchestration: Pick<RuntimeOrchestration, 'getExistingOrchestrationDbForReceipts'>
}) {
  const wired = createBotLookupIndex(() => bots.wiredBots())
  const { lookAround } = bots
  return (
    sessionId: string,
    foundingLocation?: AgentSessionExecutionLocation,
    foundingRecord?: AgentSessionRecord
  ): AgentJournalBotUsageOwner | null => {
    if (bots.wiredBots().length === 0) {
      return null
    }
    const db = orchestration.getExistingOrchestrationDbForReceipts()
    const store = getStructuredAgentSessionHost()?.deps.store
    const record = store?.getRecord(sessionId) ?? foundingRecord
    const unmeteredSources = botBudgetSessionSources(
      sessionId,
      (id) => (id === sessionId ? record : store?.getRecord(id)),
      db,
      (nativeId) => store?.providerAliasOwner(nativeId) ?? null,
      (id, source) =>
        lookAround.botOfLook(id) ??
        lookAround.botOfTidyUp(id) ??
        wired.byHome(source?.location.workspaceId)?.id ??
        null
    )
    const worker = resolveStructuredWorkerIdentityForSession(sessionId, db)
    if (worker) {
      const dispatchId =
        db?.workerTerminals.getWorkerTerminalResourceByHandle(worker.handle)?.owner_dispatch_id ??
        db?.dispatchLookup.getLatestDispatchForTerminal(worker.handle, worker.paneKey)?.id
      return {
        kind: 'unknown',
        reason: 'worker',
        unmeteredSources,
        ...(dispatchId ? { dispatchId } : {})
      }
    }
    const location = record?.location ?? foundingLocation
    if (!location) {
      return { kind: 'unknown', reason: 'unavailable', unmeteredSources }
    }
    const maintenanceBot = lookAround.botOfLook(sessionId) ?? lookAround.botOfTidyUp(sessionId)
    const inheritedOwner = record?.forkedFrom?.botUsageOwner
    const inheritedBot = inheritedOwner?.kind === 'bot' ? inheritedOwner : null
    const bot = maintenanceBot ? wired.byId(maintenanceBot) : wired.byHome(location.workspaceId)
    if (inheritedBot && (!bot || inheritedBot.botId === bot.id)) {
      return {
        kind: 'bot',
        botId: inheritedBot.botId,
        chatSessionId: sessionId,
        unmeteredSources
      }
    }
    return bot
      ? { kind: 'bot', botId: bot.id, chatSessionId: sessionId, unmeteredSources }
      : { kind: 'unknown', reason: 'lineage', unmeteredSources }
  }
}
