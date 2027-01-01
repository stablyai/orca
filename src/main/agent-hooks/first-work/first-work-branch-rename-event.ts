import type * as FirstWorkBranchRename from './first-work-branch-rename'
import type { FirstWorkBranchRenameDeps } from './first-work-branch-rename-deps'

export type FirstWorkBranchRenameEvent = {
  paneKey: string
  connectionId?: string | null
  /** Untrusted agent echo; use only as a fallback. */
  worktreeId: string | undefined
  tabId: string | undefined
  /** The folder a chat is held to, wherever its tab is. */
  launchDirectory?: string
  state: string
  prompt: string | undefined
  assistantMessage: string | undefined
  isReplay: boolean | undefined
  agentType: string | undefined
}

let handler: Promise<typeof FirstWorkBranchRename> | undefined

// Terminal and native turns must reach the same admission check in the order received.
export function dispatchFirstWorkRename(
  event: FirstWorkBranchRenameEvent,
  deps: FirstWorkBranchRenameDeps
): Promise<void> {
  handler ??= import('./first-work-branch-rename').catch((error: unknown) => {
    handler = undefined
    throw error
  })
  return handler
    .then(({ maybeAutoRenameBranchOnFirstWork }) => maybeAutoRenameBranchOnFirstWork(event, deps))
    .catch(() => {
      console.warn('[first-work-rename] could not handle first work')
    })
}
