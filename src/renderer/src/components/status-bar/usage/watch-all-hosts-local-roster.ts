import {
  emptyClaudeAccountsState,
  emptyCodexAccountsState,
  type ProviderAccountsSnapshot
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'

export function watchAllHostsLocalRoster(handlers: {
  onSnapshot: (snapshot: ProviderAccountsSnapshot) => void
  onUnavailable: () => void
}) {
  let closed = false
  let claude: ProviderAccountsSnapshot['claude'] | null = null
  let codex: ProviderAccountsSnapshot['codex'] | null = null
  let claudeDone = false
  let codexDone = false
  const publish = () => {
    if (closed || !claudeDone || !codexDone) {
      return
    }
    if (!claude && !codex) {
      handlers.onUnavailable()
      return
    }
    const failedProviders: ('claude' | 'codex')[] = []
    if (!claude) {
      failedProviders.push('claude')
    }
    if (!codex) {
      failedProviders.push('codex')
    }
    handlers.onSnapshot({
      claude: claude ?? emptyClaudeAccountsState(),
      codex: codex ?? emptyCodexAccountsState(),
      rateLimits: null,
      ...(failedProviders.length ? { failedProviders } : {})
    })
  }
  const claudeTimer = window.setTimeout(() => {
    claudeDone = true
    publish()
  }, 15_000)
  const codexTimer = window.setTimeout(() => {
    codexDone = true
    publish()
  }, 15_000)
  void Promise.resolve()
    .then(() => window.api.claudeAccounts.list())
    .then(
      (value) => {
        window.clearTimeout(claudeTimer)
        claude = value
        claudeDone = true
        publish()
      },
      () => {
        window.clearTimeout(claudeTimer)
        claudeDone = true
        publish()
      }
    )
  void Promise.resolve()
    .then(() => window.api.codexAccounts.list())
    .then(
      (value) => {
        window.clearTimeout(codexTimer)
        codex = value
        codexDone = true
        publish()
      },
      () => {
        window.clearTimeout(codexTimer)
        codexDone = true
        publish()
      }
    )
  return {
    close: () => {
      closed = true
      window.clearTimeout(claudeTimer)
      window.clearTimeout(codexTimer)
    }
  }
}
