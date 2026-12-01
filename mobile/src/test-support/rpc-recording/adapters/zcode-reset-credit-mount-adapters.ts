import { mountFixture } from '../react-mounting/recorder-fixture-shape'
import type { operationModuleLoader } from '../module-mounting/operation-module-loader'
import type { MountAdapter } from '../scenarios/recording-scenario'
import type { AccountsSnapshot } from '../../../accounts/accounts-snapshot'
import type * as accountsSnapshot from '../../../accounts/accounts-snapshot'
import type * as zcodeResetCredit from '../../../components/zcode-reset-credit'

const ACCOUNT_REVISION = 1_700_000_000_000

const CONFIRMATION_SCOPE = 'v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'

/** The host owns the idempotency key; the phone echoes the inventory's confirmation scope. */
const ZCODE_ACCOUNTS = mountFixture<AccountsSnapshot>({
  claude: { accounts: [], activeAccountId: null },
  codex: { accounts: [], activeAccountId: null },
  rateLimits: {
    claude: null,
    codex: null,
    zcode: {
      provider: 'zcode',
      session: null,
      weekly: null,
      rateLimitResetCredits: { availableCount: 1, confirmationScope: CONFIRMATION_SCOPE },
      updatedAt: ACCOUNT_REVISION,
      error: null,
      status: 'ok'
    },
    inactiveClaudeAccounts: [],
    inactiveCodexAccounts: []
  }
})

/** Spending one zcode rate-limit reset (重置卡); the host coordinator is what makes it idempotent. */
export function zcodeResetCreditMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'accounts.zcode-reset-credit': ({ client }) => {
      const card = modules.load<typeof zcodeResetCredit>(
        'mobile/src/components/zcode-reset-credit.ts'
      )
      // Why: decode here too — a fixture the product's own reader refuses must not record.
      modules
        .load<typeof accountsSnapshot>('mobile/src/accounts/accounts-snapshot.ts')
        .decodeAccountsSnapshot(ZCODE_ACCOUNTS)
      let settled: unknown = null
      return {
        action(name, args) {
          if (name !== 'confirm') {
            throw new Error(`Unknown rate-limit reset action: ${name}`)
          }
          const resetType = args.resetType === 'WEEK' ? 'WEEK' : 'FIVE_HOUR'
          const pending = card.requestZcodeResetCredit(client, resetType, CONFIRMATION_SCOPE)
          void pending.then(
            (refreshed) => {
              settled = { resetType, snapshot: refreshed }
            },
            () => undefined
          )
          return pending
        },
        state: () => ({ settled }),
        dispose: () => {}
      }
    }
  }
}
