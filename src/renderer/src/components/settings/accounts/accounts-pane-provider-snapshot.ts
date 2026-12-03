import type { AccountsPaneSectionModel } from './accounts-pane-types'

type ProviderAccountsSnapshot = {
  claude: AccountsPaneSectionModel['claudeAccounts']
  codex: AccountsPaneSectionModel['codexAccounts']
  failedProviders?: ('claude' | 'codex')[]
}

type ProviderAccountsSetters = readonly [
  (accounts: AccountsPaneSectionModel['claudeAccounts']) => void,
  (loaded: boolean) => void,
  (accounts: AccountsPaneSectionModel['codexAccounts']) => void,
  (loaded: boolean) => void
]

export function updateProviderAccountsFromSnapshot(
  snapshot: ProviderAccountsSnapshot,
  [setClaudeAccounts, setClaudeLoaded, setCodexAccounts, setCodexLoaded]: ProviderAccountsSetters
): void {
  if (!snapshot.failedProviders?.includes('claude')) {
    setClaudeAccounts(snapshot.claude)
    setClaudeLoaded(true)
  }
  if (!snapshot.failedProviders?.includes('codex')) {
    setCodexAccounts(snapshot.codex)
    setCodexLoaded(true)
  }
}
