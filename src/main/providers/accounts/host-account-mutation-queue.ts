import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import {
  dismissAutomaticAccountSwitchCuts,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'

type FloorSettings = Pick<
  AutomaticAccountSwitchSettings,
  'automaticAccountSwitchFloors' | 'accountCooldowns'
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
type ManagedAccountsSettings = {
  claudeManagedAccounts?: readonly { id: string }[]
  codexManagedAccounts?: readonly { id: string }[]
}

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

export function writeHostSwitchState<T extends Pick<FloorSettings, 'accountCooldowns'>>(
  store: { updateSettings?: (patch: T, options?: { notifyListeners?: boolean }) => unknown },
  patch: T
): void {
  if ('accountCooldowns' in patch) {
    store.updateSettings?.(patch, { notifyListeners: true })
  } else {
    store.updateSettings?.(patch)
  }
}

function managedAccountIds(
  provider: OrderedAccountProvider,
  settings: ManagedAccountsSettings
): string[] {
  const accounts =
    provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts
  return accounts?.map((account) => account.id) ?? []
}

const KEY = 'accounts'

/** Serializes one provider's account changes and keeps a person's apart from the automatic switch's. */
export class HostAccountMutationQueue {
  private readonly queue = new Map<string, Promise<void>>()

  constructor(
    private readonly provider: OrderedAccountProvider,
    private readonly store: {
      getSettings: () => HostSelectionSettings & FloorSettings & ManagedAccountsSettings
      updateSettings: (patch: FloorSettings, options?: { notifyListeners?: boolean }) => unknown
    },
    /** Whether a saved account runs on the System default login, which then holds its mark. */
    private readonly coveredBySystemDefault: (accountId: string) => boolean = () => false
  ) {}

  readonly idle = (): boolean => !this.queue.has(KEY)

  async whenIdle(): Promise<void> {
    while (this.queue.has(KEY)) {
      await this.queue.get(KEY)
    }
  }

  /** A person's change (pick, add, sign in again, remove). When it leaves the host on another
   *  account or removes one, quota stops up to then no longer switch it: only a later stop may override it.
   *  When `clearSelectedCooldown` is set (an explicit manual pick), also clear any cooldown mark
   *  on the picked account even if it was already selected. */
  person<T>(
    change: () => Promise<T>,
    options?: { clearSelectedCooldownForAccountId?: string | null }
  ): Promise<T> {
    return runKeyedSerializedOperation(this.queue, KEY, async () => {
      const beforeSettings = this.store.getSettings()
      const before = hostSelectionId(this.provider, beforeSettings)
      const beforeIds = managedAccountIds(this.provider, beforeSettings)
      let succeeded = false
      try {
        const result = await change()
        succeeded = true
        return result
      } finally {
        const settings = this.store.getSettings()
        const picked = hostSelectionId(this.provider, settings)
        const afterIds = new Set(managedAccountIds(this.provider, settings))
        const removed = beforeIds.some((id) => !afterIds.has(id))
        if (picked !== before || removed) {
          writeHostSwitchState(this.store, {
            ...dismissAutomaticAccountSwitchCuts(settings, [this.provider]),
            ...(picked !== before ? this.pickedAccountMarkCleared(settings, picked) : null)
          })
        } else if (
          succeeded &&
          options &&
          'clearSelectedCooldownForAccountId' in options &&
          picked === options.clearSelectedCooldownForAccountId
        ) {
          const cleared = this.pickedAccountMarkCleared(settings, picked)
          if (cleared) {
            writeHostSwitchState(this.store, cleared)
          }
        }
      }
    })
  }

  /** A person picked this account: the mark a quota stop left on it no longer holds it out. */
  private pickedAccountMarkCleared(
    settings: FloorSettings,
    picked: string | null
  ): Pick<FloorSettings, 'accountCooldowns'> | null {
    try {
      const key =
        picked === null || this.coveredBySystemDefault(picked)
          ? HOST_SYSTEM_DEFAULT_USAGE_IDS[this.provider]
          : picked
      const marks = settings.accountCooldowns?.[this.provider]
      if (!marks || !Object.hasOwn(marks, key)) {
        return null
      }
      const { [key]: _cleared, ...rest } = marks
      return { accountCooldowns: { ...settings.accountCooldowns, [this.provider]: rest } }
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
    const selected = runKeyedSerializedOperation(this.queue, KEY, () =>
      select(() => this.queue.get(KEY) === tail)
    )
    const tail = this.queue.get(KEY)
    return selected
  }
}
