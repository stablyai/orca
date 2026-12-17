import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import {
  dismissAutomaticAccountSwitchCuts,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'
import { startSpan } from '../../observability/tracer'

type FloorSettings = Pick<
  AutomaticAccountSwitchSettings,
  'automaticAccountSwitchFloors' | 'accountCooldowns' | 'accountFallbackCooldowns'
>
type HostSelectionSettings = Partial<
  Pick<
    GlobalSettings,
    | 'activeClaudeManagedAccountId'
    | 'activeClaudeManagedAccountIdsByRuntime'
    | 'activeCodexManagedAccountId'
    | 'activeCodexManagedAccountIdsByRuntime'
  >
>

export function markManagedAccountSignedOut<
  T extends { id: string; lastAuthenticatedAt: number; signedOutAt?: number }
>(accounts: readonly T[], accountId: string, signedOutAt: number): T[] | null {
  const match = accounts.find((account) => account.id === accountId)
  if (
    !match ||
    match.lastAuthenticatedAt > signedOutAt ||
    (match.signedOutAt ?? 0) >= signedOutAt
  ) {
    return null
  }
  return accounts.map((account) =>
    account.id === accountId ? { ...account, signedOutAt } : account
  )
}

export function hostSelectionId(
  provider: OrderedAccountProvider,
  settings: HostSelectionSettings
): string | null {
  return provider === 'claude'
    ? (settings.activeClaudeManagedAccountIdsByRuntime?.host ??
        settings.activeClaudeManagedAccountId ??
        null)
    : (settings.activeCodexManagedAccountIdsByRuntime?.host ??
        settings.activeCodexManagedAccountId ??
        null)
}

const KEY = 'accounts'

/** Serializes one provider's account changes and keeps a person's apart from the automatic switch's. */
export class HostAccountMutationQueue {
  private readonly queue = new Map<string, Promise<void>>()

  constructor(
    private readonly provider: OrderedAccountProvider,
    private readonly store: {
      getSettings: () => HostSelectionSettings & FloorSettings
      updateSettings: (patch: FloorSettings) => unknown
    },
    /** Whether a saved account runs on the System default login, which then holds its mark. */
    private readonly coveredBySystemDefault: (accountId: string) => boolean = () => false
  ) {}

  readonly idle = (): boolean => !this.queue.has(KEY)

  /** A person's change (pick, add, sign in again, remove). When it leaves the host on another
   *  account, quota stops up to then no longer switch it: only a later stop may override it. */
  person<T>(change: () => Promise<T>): Promise<T> {
    return runKeyedSerializedOperation(this.queue, KEY, async () => {
      const before = hostSelectionId(this.provider, this.store.getSettings())
      try {
        return await change()
      } finally {
        const settings = this.store.getSettings()
        const picked = hostSelectionId(this.provider, settings)
        if (picked !== before) {
          this.trace(before, picked, 'person')
          this.store.updateSettings({
            ...dismissAutomaticAccountSwitchCuts(settings, [this.provider]),
            ...this.pickedAccountMarkCleared(settings, picked)
          })
        }
      }
    })
  }

  /** A person picked this account: the mark a quota stop left on it no longer holds it out. */
  private pickedAccountMarkCleared(
    settings: FloorSettings,
    picked: string | null
  ): Pick<FloorSettings, 'accountCooldowns' | 'accountFallbackCooldowns'> | null {
    try {
      const key =
        picked === null || this.coveredBySystemDefault(picked)
          ? HOST_SYSTEM_DEFAULT_USAGE_IDS[this.provider]
          : picked
      const drop = (m: FloorSettings['accountCooldowns']) => {
        const e = m?.[this.provider]
        if (!e || !Object.hasOwn(e, key)) {
          return undefined
        }
        const { [key]: _, ...rest } = e
        return { ...m, [this.provider]: rest }
      }
      const [cd, fb] = [drop(settings.accountCooldowns), drop(settings.accountFallbackCooldowns)]
      if (!cd && !fb) {
        return null
      }
      return { ...(cd && { accountCooldowns: cd }), ...(fb && { accountFallbackCooldowns: fb }) }
    } catch (error) {
      // The pick already committed; a failed login read must not replace its result.
      console.warn('[accounts] Could not clear the picked account limit mark:', error)
      return null
    }
  }

  /** The automatic switch's select: skipped while a change is queued, and it leaves earlier stops
   *  in place so one already open on the destination still chains on. */
  automaticSwitchIfIdle<T>(
    select: (stillIdle: () => boolean) => Promise<T>
  ): Promise<T | undefined> {
    if (!this.idle()) {
      return Promise.resolve(undefined)
    }
    const selected = runKeyedSerializedOperation(this.queue, KEY, async () => {
      const before = hostSelectionId(this.provider, this.store.getSettings())
      try {
        return await select(() => this.queue.get(KEY) === tail)
      } finally {
        const after = hostSelectionId(this.provider, this.store.getSettings())
        if (after !== before) {
          this.trace(before, after, 'automatic')
        }
      }
    })
    const tail = this.queue.get(KEY)
    return selected
  }

  /** Persists each host account change so a later unexpected switch can be traced to its cause. */
  private trace(from: string | null, to: string | null, cause: 'person' | 'automatic'): void {
    startSpan('accounts.select', { attributes: { provider: this.provider, from, to, cause } }).end()
  }
}
