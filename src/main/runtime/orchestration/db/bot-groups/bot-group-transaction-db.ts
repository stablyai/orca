import type { OrchestrationDbConnection } from '../orchestration-db'

export function runBotGroupTransaction(this: OrchestrationDbConnection, work: () => void): void {
  this.db.exec('SAVEPOINT bot_group_write')
  try {
    work()
    this.db.exec('RELEASE bot_group_write')
  } catch (error) {
    if (this.db.isTransaction) {
      this.db.exec('ROLLBACK TO bot_group_write')
      this.db.exec('RELEASE bot_group_write')
    }
    throw error
  }
}
