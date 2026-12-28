import { runJournalTransaction } from '../native-chat/agent-session-journal/database/journal-database'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { vi } from 'vitest'
import type { OrcaRuntimeService } from './orca-runtime'
import type { AgentSessionRecordStore } from './agent-session/records/agent-session-record-store'
import type { RuntimeStore } from './construction/runtime-store-contract'
import { ensureJournalBotBudgetSchema } from '../native-chat/agent-session-journal/database/journal-bot-budget-schema'
import { applyJournalBotBudgetMaintenance } from '../native-chat/agent-session-journal/journal-bot-budget-maintenance'
import { JournalSqlBotBudgets } from '../native-chat/agent-session-journal/journal-sql-bot-budgets'

/** Test callers share their existing in-memory database with the real budget ledger. */
export function installBotBudgetJournalFixture(
  runtime: OrcaRuntimeService,
  getConversation: AgentSessionRecordStore['getConversation'] = (id) =>
    getStructuredAgentSessionHost()?.deps.store.getConversation(id) ?? null
): void {
  const db = runtime.parts.orchestration.getOrchestrationDb().db
  ensureJournalBotBudgetSchema(db, 0)
  const botBudgets = new JournalSqlBotBudgets({
    maintain: async (command) => {
      if (
        command.kind === 'bot-budget' ||
        command.kind === 'bot-budget-owners' ||
        command.kind === 'bot-budget-active-sources' ||
        command.kind === 'bot-budget-owner-sessions' ||
        command.kind === 'bot-budget-unavailable' ||
        command.kind === 'bot-budget-source-begin' ||
        command.kind === 'bot-budget-unavailable-end'
      ) {
        return runJournalTransaction(db, () => applyJournalBotBudgetMaintenance(db, command))
      }
      throw new Error(`Unexpected budget fixture command: ${command.kind}`)
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission uses only the conversation reader and real budget ledger in this facade.
  const records = { getConversation, botBudgets } as AgentSessionRecordStore
  vi.spyOn(runtime, 'openAgentSessionRecordStore').mockResolvedValue(records)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these uninitialized runtimes need only the bot catalog for workspace ownership reads.
  const store = { getBots: () => runtime.bots.list() } as RuntimeStore
  const configured = runtime.requireStore.bind(runtime)
  vi.spyOn(runtime, 'requireStore').mockImplementation(() => {
    try {
      return configured()
    } catch {
      return store
    }
  })
}
