export type FirstWorkBranchRenameEvent = {
  paneKey: string
  /** Untrusted agent echo; use only as a fallback. */
  worktreeId: string | undefined
  tabId: string | undefined
  state: string
  prompt: string | undefined
  readFullPrompt?: () => Promise<string>
  assistantMessage: string | undefined
  isReplay: boolean | undefined
  agentType: string | undefined
}
