import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { getRequiredWorktreeSelector } from '../workspace-selection/workspace-selector'
import { folderIdOfSelector } from '../../shared/workspace/identity/workspace-scope'
import { refuseFolderWorkspaceActivation } from './folder-workspace-mutations'
import {
  askThisComputerWindow,
  wantsThisComputerWindow,
  type ThisComputerWindow
} from '../terminals/paired-terminal-desktop-reveal'

type WorktreeActivateResult = {
  worktreeId: string
  hostWindow?: 'requested' | 'none' | 'unavailable'
  /** --here: what the Orca window on this computer did; the server's window is not asked. */
  thisComputerWindow?: ThisComputerWindow
}

function describeWindowOutcome(
  worktreeId: string,
  outcome: ThisComputerWindow | undefined,
  computer: string
): string {
  if (outcome === 'none') {
    return `No Orca window is open on ${computer}; nothing was opened.`
  }
  if (outcome === 'unavailable') {
    return `Could not reach the Orca window on ${computer}; nothing was opened.`
  }
  // Requested means the host submitted it to its window, never that the window switched; an
  // older host does not say whether a window got it.
  return outcome === 'requested'
    ? `Asked the Orca window on ${computer} to open ${worktreeId}.`
    : `Asked ${computer} to open ${worktreeId}.`
}

function formatWorktreeActivate(
  { worktreeId, hostWindow, thisComputerWindow }: WorktreeActivateResult,
  remote: boolean,
  environment: string | null
): string {
  if (thisComputerWindow === 'unavailable') {
    // --here reached this computer's window or failed the call; either way it did not open it.
    return `The Orca window on this computer did not open ${worktreeId}; nothing was opened.`
  }
  if (thisComputerWindow) {
    return describeWindowOutcome(worktreeId, thisComputerWindow, 'this computer')
  }
  // An empty ORCA_ENVIRONMENT beside a pairing code names no computer.
  const name = environment || null
  const computer = remote ? (name ?? 'the paired computer') : 'this computer'
  return describeWindowOutcome(worktreeId, hostWindow, computer)
}

export const WORKTREE_ACTIVATE_HANDLERS: Record<string, CommandHandler> = {
  // Opening a workspace is the request that wakes a sleeping recipe VM behind it (#36923).
  'worktree activate': async ({ flags, client, cwd, json }) => {
    const worktree = await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    const folderId = folderIdOfSelector(worktree)
    if (folderId !== undefined) {
      refuseFolderWorkspaceActivation(folderId)
    }
    const here = wantsThisComputerWindow(flags, client)
    const result = await client.call<WorktreeActivateResult>('worktree.activate', {
      worktree,
      // A paired caller's default is its own view; the CLI asks the host window only, or with
      // --here no window there (the server still wakes a sleeping recipe VM).
      navigation: here ? 'caller' : 'host'
    })
    if (here) {
      const { worktreeId } = result.result
      const thisComputerWindow = await askThisComputerWindow(client, async () => ({
        worktreeId,
        tabId: null,
        leafId: null
      }))
      result.result = { ...result.result, thisComputerWindow }
    }
    printResult(result, json, (value) =>
      formatWorktreeActivate(value, client.isRemote, client.environmentSelector)
    )
  }
}
