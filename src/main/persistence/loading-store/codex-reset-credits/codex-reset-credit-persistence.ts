import {
  parseCodexResetCreditAttemptLedger,
  type CodexResetCreditAttemptLedger
} from '../../../../shared/agent-accounts/codex/codex-reset-credit-attempt-ledger'
import type { PrimaryStateWriteOperations } from '../profile-writing/primary-state-writes'
import type { StoreRuntimeState } from '../store-runtime-state'

export class CodexResetCreditPersistence {
  constructor(
    private readonly runtime: Pick<StoreRuntimeState, 'changes' | 'state'>,
    private readonly writes: PrimaryStateWriteOperations
  ) {}

  getCodexResetCreditAttemptLedger(): CodexResetCreditAttemptLedger {
    return parseCodexResetCreditAttemptLedger(this.runtime.state.codexResetCreditAttemptLedger)
  }

  replaceCodexResetCreditAttemptLedgerAndFlush(
    ledger: CodexResetCreditAttemptLedger
  ): Promise<void> {
    const { runtime } = this
    const next = parseCodexResetCreditAttemptLedger(ledger)
    return this.writes.runDurableMutation(() => {
      const previous = runtime.state.codexResetCreditAttemptLedger
      runtime.state.codexResetCreditAttemptLedger = next
      runtime.changes.markDomains('codexResetCreditAttemptLedger')
      return {
        value: undefined,
        rollback: () => {
          if (runtime.state.codexResetCreditAttemptLedger === next) {
            runtime.state.codexResetCreditAttemptLedger = previous
          }
        }
      }
    })
  }
}
