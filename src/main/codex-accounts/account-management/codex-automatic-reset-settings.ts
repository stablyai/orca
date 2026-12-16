import type { CodexAutomaticResetKind } from '../../../shared/agent-accounts/codex/codex-automatic-reset-policy'
import type {
  CodexExpiringResetStatus,
  CodexManagedAccount,
  CodexManagedAccountSummary
} from '../../../shared/agent-accounts/managed-account-types'
import type { Store } from '../../persistence/loading-store/store'

export class CodexAutomaticResetSettings {
  private readonly statuses = new Map<
    string,
    { revision: number; status: CodexExpiringResetStatus }
  >()
  constructor(
    private readonly store: Pick<Store, 'getSettings' | 'updateSettings'>,
    private readonly onChanged: () => void
  ) {}

  status(
    account: CodexManagedAccount
  ): Pick<CodexManagedAccountSummary, 'expiringResetStatus' | 'lowQuotaResetStatus'> {
    const expiry = this.statuses.get(JSON.stringify([account.id, 'expiry']))
    const low = this.statuses.get(JSON.stringify([account.id, 'low-quota']))
    return {
      ...(account.autoUseExpiringReset && expiry?.revision === account.updatedAt
        ? { expiringResetStatus: expiry.status }
        : {}),
      ...(account.autoUseResetOnLowQuota && low?.revision === account.updatedAt
        ? { lowQuotaResetStatus: low.status }
        : {})
    }
  }

  set(account: CodexManagedAccount, enabled: boolean, policy: CodexAutomaticResetKind): void {
    const field = policy === 'expiry' ? 'autoUseExpiringReset' : 'autoUseResetOnLowQuota'
    if ((account[field] === true) === enabled) {
      return
    }
    this.store.updateSettings(
      {
        codexManagedAccounts: this.store
          .getSettings()
          .codexManagedAccounts.map((candidate) =>
            candidate.id === account.id ? { ...candidate, [field]: enabled } : candidate
          )
      },
      { notifyListeners: true }
    )
    this.statuses.delete(JSON.stringify([account.id, policy]))
    this.onChanged()
  }

  record(
    account: CodexManagedAccount,
    status: CodexExpiringResetStatus,
    policy: CodexAutomaticResetKind
  ): void {
    const current = this.store
      .getSettings()
      .codexManagedAccounts.find((entry) => entry.id === account.id)
    const field = policy === 'expiry' ? 'autoUseExpiringReset' : 'autoUseResetOnLowQuota'
    if (current?.[field] !== true || current.updatedAt !== account.updatedAt) {
      return
    }
    const key = JSON.stringify([account.id, policy])
    const previous = this.statuses.get(key)
    if (previous?.revision === account.updatedAt && previous.status === status) {
      return
    }
    this.statuses.set(key, { revision: account.updatedAt, status })
    this.onChanged()
  }
}
