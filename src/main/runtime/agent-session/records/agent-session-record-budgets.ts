import { AgentSessionRecordForgets } from './agent-session-record-forgets'

export abstract class AgentSessionRecordBudgets extends AgentSessionRecordForgets {
  get botBudgets() {
    return this.journalDatabase.botBudgets
  }
}
