import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { getRequiredWorktreeSelector } from '../workspace-selection/workspace-selector'
import { folderIdOfSelector } from '../../shared/workspace/identity/workspace-scope'
import { refuseFolderWorkspaceActivation } from './folder-workspace-mutations'

type WorktreeActivateResult = {
  worktreeId: string
  hostWindow?: 'requested' | 'none' | 'unavailable'
}

function formatWorktreeActivate(
  { worktreeId, hostWindow }: WorktreeActivateResult,
  remote: boolean,
  environment: string | null
): string {
  // An empty ORCA_ENVIRONMENT beside a pairing code names no computer.
  const name = environment || null
  const computer = remote ? (name ?? 'the paired computer') : 'this computer'
  if (hostWindow === 'none') {
    return `No screen changed: no Orca window is open on ${computer} to show ${worktreeId}.`
  }
  if (hostWindow === 'unavailable') {
    return `No screen changed: could not submit the request to the Orca window on ${computer} to open ${worktreeId}.`
  }
  const scope = remote
    ? name
      ? `Remote window only (${name})`
      : 'Remote window only'
    : 'Local window only'
  // Requested means the host submitted it to its window, never that the window switched.
  const request =
    hostWindow === 'requested'
      ? `requested that the Orca window on ${computer} open ${worktreeId}; Orca does not confirm it switched.`
      : `requested that ${worktreeId} open on ${computer}; this Orca version does not report whether the request was submitted to a window.`
  return `${scope}: ${request} No screen changes on any other computer, phone, or Slack.`
}

export const WORKTREE_ACTIVATE_HANDLERS: Record<string, CommandHandler> = {
  // Opening a workspace is the request that wakes a sleeping recipe VM behind it (#36923).
  'worktree activate': async ({ flags, client, cwd, json }) => {
    const worktree = await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    const folderId = folderIdOfSelector(worktree)
    if (folderId !== undefined) {
      refuseFolderWorkspaceActivation(folderId)
    }
    const result = await client.call<WorktreeActivateResult>('worktree.activate', {
      worktree,
      // A paired caller's default is its own view; the CLI asks the host window only.
      navigation: 'host'
    })
    printResult(result, json, (value) =>
      formatWorktreeActivate(value, client.isRemote, client.environmentSelector)
    )
  }
}
