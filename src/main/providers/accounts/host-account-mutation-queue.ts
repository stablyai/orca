import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  automaticAccountSwitchAfter,
  dismissAutomaticAccountSwitchCuts,
  type AutomaticAccountSwitchProvider,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'

type FloorSettings = Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchFloors'>
type HostSelectionSettings = Partial<
  Pick<
    GlobalSettings,
    | 'activeClaudeManagedAccountId'
    | 'activeClaudeManagedAccountIdsByRuntime'
    | 'activeCodexManagedAccountId'
    | 'activeCodexManagedAccountIdsByRuntime'
  >
>

export type AccountSwitchComparableSettings = Partial<
  Pick<
    GlobalSettings,
    | 'agentDefaultEnv'
    | 'httpProxyUrl'
    | 'httpProxyBypassRules'
    | 'antigravityChatAuth'
    | 'nativeChatInheritShellEnvironment'
    | 'nativeChatShellEnvironmentVariables'
    | 'claudeManagedAccounts'
    | 'codexManagedAccounts'
    | 'providerAccountOrder'
  >
> &
  HostSelectionSettings &
  AutomaticAccountSwitchSettings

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

export function sameAutomaticSwitchSettings(
  provider: AutomaticAccountSwitchProvider,
  before: AccountSwitchComparableSettings,
  latest: AccountSwitchComparableSettings
): boolean {
  if (before === latest) {
    return true
  }
  const shared =
    latest.automaticAccountSwitching === before.automaticAccountSwitching &&
    automaticAccountSwitchAfter(latest, provider) ===
      automaticAccountSwitchAfter(before, provider) &&
    latest.accountCooldowns?.[provider] === before.accountCooldowns?.[provider] &&
    latest.automaticAccountSwitchHandledCuts?.[provider] ===
      before.automaticAccountSwitchHandledCuts?.[provider] &&
    latest.agentDefaultEnv?.[provider] === before.agentDefaultEnv?.[provider] &&
    latest.httpProxyUrl === before.httpProxyUrl &&
    latest.httpProxyBypassRules === before.httpProxyBypassRules
  if (!shared) {
    return false
  }
  if (provider === 'antigravity') {
    return (
      latest.antigravityChatAuth === before.antigravityChatAuth &&
      latest.nativeChatInheritShellEnvironment === before.nativeChatInheritShellEnvironment &&
      latest.nativeChatShellEnvironmentVariables === before.nativeChatShellEnvironmentVariables
    )
  }
  return (
    hostSelectionId(provider, latest) === hostSelectionId(provider, before) &&
    (provider === 'claude' ? latest.claudeManagedAccounts : latest.codexManagedAccounts) ===
      (provider === 'claude' ? before.claudeManagedAccounts : before.codexManagedAccounts) &&
    latest.providerAccountOrder?.[provider] === before.providerAccountOrder?.[provider]
  )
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
    }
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
        if (hostSelectionId(this.provider, settings) !== before) {
          this.store.updateSettings(dismissAutomaticAccountSwitchCuts(settings, [this.provider]))
        }
      }
    })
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
