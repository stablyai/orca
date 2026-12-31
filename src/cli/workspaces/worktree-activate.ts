import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { getRequiredWorktreeSelector } from '../workspace-selection/workspace-selector'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import { refuseFolderWorkspaceActivation } from './folder-workspace-mutations'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import type { WorktreeActivateResult } from '#shared/rpc-contract/workspaces/worktree-rpc-results'
import { revealPairedWorktreeOnLocalDesktop } from '../terminals/paired-terminal-desktop-reveal'
import { refuseRelayedWslWindowCommand } from '../hosts/relayed-wsl-refusal'

function formatWorktreeActivate(
  { worktreeId, hostWindow }: WorktreeActivateResult,
  remote: boolean,
  environment: string | null
): string {
  // An empty ORCA_ENVIRONMENT beside a pairing code names no computer.
  const name = environment || null
  const computer = remote ? (name ?? 'the paired computer') : 'this computer'
  if (hostWindow === 'none') {
    return `No Orca window is open on ${computer}; nothing was opened.`
  }
  if (hostWindow === 'unavailable') {
    return `Could not reach the Orca window on ${computer}; nothing was opened.`
  }
  // Requested means the host submitted it to its window, never that the window switched; an
  // older host does not say whether a window got it.
  return hostWindow === 'requested'
    ? `Asked the Orca window on ${computer} to open ${worktreeId}.`
    : `Asked ${computer} to open ${worktreeId}.`
}

export const WORKTREE_ACTIVATE_HANDLERS: Record<string, CommandHandler> = {
  // Opening a workspace is the request that wakes a sleeping recipe VM behind it (#36923).
  'worktree activate': async ({ flags, client, cwd, json }) => {
    refuseRelayedWslWindowCommand(client, '`orca worktree activate`')
    const worktree = await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    const folderId = folderIdOfSelector(worktree)
    if (folderId !== undefined) {
      refuseFolderWorkspaceActivation(folderId, followUpServerFlag(flags))
    }
    if (client.environmentSelector) {
      // Resolves the id and wakes a sleeping VM without moving the server's window.
      const opened = await client.call('worktree.activate', { worktree, navigation: 'caller' })
      if (await revealPairedWorktreeOnLocalDesktop(client, opened.result.worktreeId)) {
        const shown = { ...opened, result: { ...opened.result, hostWindow: 'requested' as const } }
        printResult(shown, json, (value) => formatWorktreeActivate(value, false, null))
        return
      }
    }
    const result = await client.call('worktree.activate', {
      worktree,
      // A paired caller's default is its own view; the CLI asks the host window only.
      navigation: 'host'
    })
    printResult(result, json, (value) =>
      formatWorktreeActivate(value, client.isRemote, client.environmentSelector)
    )
  }
}
