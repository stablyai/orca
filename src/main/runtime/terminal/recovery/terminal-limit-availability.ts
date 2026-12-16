import type { AutomaticSwitchProvider } from '../../../providers/accounts/automatic-switch-adapter'

const PROVIDER_KEYS: readonly (readonly [AutomaticSwitchProvider, readonly string[]])[] = [
  [
    'claude',
    [
      'activeClaudeManagedAccountId',
      'activeClaudeManagedAccountIdsByRuntime',
      'claudeManagedAccounts',
      'pausedClaudeAccountIds'
    ]
  ],
  [
    'codex',
    [
      'activeCodexManagedAccountId',
      'activeCodexManagedAccountIdsByRuntime',
      'codexManagedAccounts',
      'pausedCodexAccountIds'
    ]
  ],
  ['antigravity', ['antigravityChatAuth', 'pausedAntigravityAccountIds']]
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
