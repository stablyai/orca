export type FirstWorkBranchRenameEvent = {
  paneKey: string
  isRemoteHost?: boolean
  /** Untrusted agent echo; use only as a fallback. */
  worktreeId: string | undefined
  tabId: string | undefined
  state: string
  prompt: string | undefined
  assistantMessage: string | undefined
  isReplay: boolean | undefined
}
