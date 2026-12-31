import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { getRequiredWorktreeSelector } from '../workspace-selection/workspace-selector'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import { refuseFolderWorkspaceActivation } from './folder-workspace-mutations'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import type { WorktreeActivateResult } from '#shared/rpc-contract/workspaces/worktree-rpc-results'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeClient } from '../runtime/client'
import {
  REVEAL_STEP_TIMEOUT_MS,
  revealPairedWorktreeOnLocalDesktop
} from '../terminals/paired-terminal-desktop-reveal'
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

async function resolvePairedWorktree(
  client: RuntimeClient,
  worktree: string
): Promise<RuntimeRpcSuccess<WorktreeActivateResult>> {
  try {
    // Activating as the caller would clear the unread mark before anything is shown.
    const found = await client.call(
      'worktree.show',
      { worktree },
      { timeoutMs: REVEAL_STEP_TIMEOUT_MS }
    )
    const { id: worktreeId, repoId } = found.result.worktree
    return {
      ...found,
      result: { repoId, worktreeId, activated: true, sleepingAgentWake: 'not-applicable' }
    }
  } catch {
    // Only worktree.activate wakes a sleeping recipe VM.
    return client.call('worktree.activate', { worktree, navigation: 'caller' })
  }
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
      const opened = await resolvePairedWorktree(client, worktree)
      if (await revealPairedWorktreeOnLocalDesktop(client, opened.result.worktreeId)) {
        // The server's window was not asked, so --json carries no hostWindow.
        printResult(opened, json, (value) =>
          formatWorktreeActivate({ ...value, hostWindow: 'requested' }, false, null)
        )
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
