import {
  watchProviderAccounts,
  type ProviderAccountsSnapshot
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'

export function watchAllHostsLocalRoster(handlers: {
  onSnapshot: (snapshot: ProviderAccountsSnapshot) => void
  onUnavailable: () => void
}) {
  let closed = false
  const timer = window.setTimeout(() => {
    if (!closed) {
      handlers.onUnavailable()
    }
  }, 15_000)
  const watcher = watchProviderAccounts(
    { kind: 'local' },
    {
      onSnapshot: (snapshot) => {
        window.clearTimeout(timer)
        if (!closed) {
          handlers.onSnapshot(snapshot)
        }
      },
      onError: (error) => {
        if (error instanceof AggregateError && !closed) {
          window.clearTimeout(timer)
          handlers.onUnavailable()
        }
      }
    }
  )
  return {
    close: () => {
      closed = true
      window.clearTimeout(timer)
      watcher.close()
    }
  }
}
