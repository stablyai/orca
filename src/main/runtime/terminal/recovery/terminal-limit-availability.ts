import type { AccountUsageUpdate } from '../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import type { AutomaticSwitchProvider } from '../../../providers/accounts/automatic-switch-adapter'

const PROVIDER_KEYS: readonly (readonly [AutomaticSwitchProvider, readonly string[]])[] = [
  [
    'claude',
    [
      'activeClaudeManagedAccountId',
      'activeClaudeManagedAccountIdsByRuntime',
      'claudeManagedAccounts'
    ]
  ],
  [
    'codex',
    ['activeCodexManagedAccountId', 'activeCodexManagedAccountIdsByRuntime', 'codexManagedAccounts']
  ],
  ['antigravity', ['antigravityChatAuth']]
]

export function subscribeTerminalLimitAvailability(
  store: {
    onSettingsChanged?: (
      listener: (updates: Readonly<Record<string, unknown>>) => void
    ) => () => void
  },
  agySelection: { onChanged: (listener: (committed: () => boolean) => void) => () => void },
  limit: {
    notifyAvailabilityChanged: (providers?: Iterable<AutomaticSwitchProvider>) => void
    registerDisposer: (dispose: () => void) => void
  },
  mover: { clearHolderSnapshots: () => void },
  noteClaudeSelectionChanged: () => void
): void {
  const unsubSettings = store.onSettingsChanged?.((updates) => {
    if (
      'activeClaudeManagedAccountId' in updates ||
      'activeClaudeManagedAccountIdsByRuntime' in updates
    ) {
      noteClaudeSelectionChanged()
    }
    if ('automaticAccountSwitching' in updates && updates.automaticAccountSwitching !== true) {
      mover.clearHolderSnapshots()
    }
    if (
      'automaticAccountSwitching' in updates ||
      'accountCooldowns' in updates ||
      'pausedAccounts' in updates ||
      'automaticAccountSwitchFloors' in updates
    ) {
      limit.notifyAvailabilityChanged()
      return
    }
    const changed = PROVIDER_KEYS.filter(([, keys]) => keys.some((k) => k in updates)).map(
      ([p]) => p
    )
    if (changed.length > 0) {
      limit.notifyAvailabilityChanged(changed)
    }
  })
  const unsubAgy = agySelection.onChanged((committed) =>
    committed() ? limit.notifyAvailabilityChanged(['antigravity']) : undefined
  )
  limit.registerDisposer(() => {
    unsubSettings?.()
    unsubAgy()
  })
}

export type TerminalLimitUsageService = {
  cachedUsageRevision(): number
  onStateChange(listener: () => void): () => void
  onUsageChange(
    listener: (updates: readonly Pick<AccountUsageUpdate, 'provider'>[]) => void
  ): () => void
}

export function subscribeTerminalLimitUsage(
  usage: TerminalLimitUsageService | null | undefined,
  wake: (providers?: Iterable<AutomaticSwitchProvider>) => void
): (() => void) | undefined {
  if (!usage) {
    return
  }
  let revision = usage.cachedUsageRevision()
  const unsubscribeState = usage.onStateChange(() => {
    const next = usage.cachedUsageRevision()
    if (next !== revision) {
      revision = next
      wake()
    }
  })
  const unsubscribeUsage = usage.onUsageChange((updates) => {
    wake(new Set(updates.map(({ provider }) => provider)))
  })
  return () => {
    unsubscribeState()
    unsubscribeUsage()
  }
}

export function captureTerminalAvailability(
  revision: () => number | undefined,
  usage?: TerminalLimitUsageService | null
): () => boolean {
  const initial = revision()
  const usageRevision = usage?.cachedUsageRevision()
  return () => revision() !== initial || usage?.cachedUsageRevision() !== usageRevision
}
