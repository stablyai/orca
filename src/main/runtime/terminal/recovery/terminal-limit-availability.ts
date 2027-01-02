import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import type { AutomaticSwitchProvider as Provider } from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import {
  antigravitySignInReleased,
  subscribeAntigravityChatSignIn
} from '../../../antigravity/chat/antigravity-chat-sign-in'
import type { LimitUsage } from './terminal-limit-eligibility'

type Settings = Partial<AccountSwitchSettings>
type Refresh = (providers?: ReadonlySet<Provider>) => void
const agy = new Set<Provider>(['antigravity'])
const claudeSelection = /^activeClaudeManagedAccountId(sByRuntime)?$/
const allScopes =
  /^(automaticAccountSwitching|automaticAccountSwitchStrategy|accountCooldowns|accountFallbackCooldowns|pausedAccounts|automaticAccountSwitchFloors|providerAccountOrder)$/
const routes = new Map<Provider, RegExp>([
  ['claude', /^(activeClaudeManagedAccountId(sByRuntime)?|claudeManagedAccounts)$/],
  [
    'codex',
    /^(activeCodexManagedAccountId(sByRuntime)?|codexManagedAccounts|codexShareHistoryAcrossAccounts)$/
  ],
  ['antigravity', /^antigravityChatAuth$/]
])
type TerminalLimitLifecycle = {
  notePtyExited: (ptyId: string) => void
  bindAvailability: (settings: () => Settings, dispose: () => void) => void
  refreshAvailability: Refresh
}

export function clearDisabledTerminalSwitches(
  updates: Settings,
  clear: (provider?: Provider) => void
) {
  if ('automaticAccountSwitching' in updates && !isAutomaticSwitchingOn(updates)) {
    clear()
  } else if (updates.automaticAccountSwitchingByProvider) {
    for (const provider of ['claude', 'codex', 'antigravity'] as const) {
      if (updates.automaticAccountSwitchingByProvider[provider] === false) {
        clear(provider)
      }
    }
  }
}

export function bindTerminalLimitAvailability(
  store: Pick<RuntimeStore, 'getSettings' | 'onSettingsChanged'>,
  limit: TerminalLimitLifecycle,
  mover: { clearHolderSnapshots: (provider?: Provider) => void },
  noteClaude: () => void
): void {
  const unsubSettings = store.onSettingsChanged?.((updates) => {
    const keys = Object.keys(updates)
    if (keys.some((key) => claudeSelection.test(key))) {
      noteClaude()
    }
    clearDisabledTerminalSwitches(updates, mover.clearHolderSnapshots)
    if (keys.some((key) => allScopes.test(key))) {
      return limit.refreshAvailability()
    }
    const providers = new Set<Provider>()
    for (const [provider, route] of routes) {
      if ('automaticAccountSwitchingByProvider' in updates || keys.some((key) => route.test(key))) {
        providers.add(provider)
      }
    }
    if (providers.size) {
      limit.refreshAvailability(providers)
    }
  })
  const unsubAgy = AGY_HOST_SELECTION.onChanged(
    (committed) => committed() && limit.refreshAvailability(agy)
  )
  limit.bindAvailability(
    () => store.getSettings(),
    () => {
      unsubSettings?.()
      unsubAgy()
    }
  )
}

export function watchLimitUsage(usage: LimitUsage | null | undefined, refresh: Refresh) {
  const state = usage?.onStateChange(() => refresh())
  const delta = usage?.onUsageChange((updates) =>
    refresh(new Set(updates.map(({ provider }) => provider)))
  )
  return () => {
    state?.()
    delta?.()
  }
}

export function watchLimitSignIn(refresh: Refresh): () => void {
  let pending: Promise<void> | null | undefined = null
  const observe = () => {
    queueMicrotask(() => {
      const flow = antigravitySignInReleased()
      if (flow && pending !== undefined && flow !== pending) {
        pending = flow
        const released = () => {
          if (pending === flow) {
            refresh(agy)
          }
        }
        void flow.then(released, released)
      }
    })
  }
  const unsubscribe = subscribeAntigravityChatSignIn(() => {
    refresh(agy)
    observe()
  })
  observe()
  return () => {
    pending = undefined
    unsubscribe()
  }
}
