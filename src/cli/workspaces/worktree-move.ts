import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { getRequiredWorktreeSelector } from '../workspace-selection/workspace-selector'

// A move seals the workspace, copies its archive and rebuilds it on the target, then moves each chat.
const WORKTREE_MOVE_TIMEOUT_MS = 30 * 60 * 1000

type WorkspaceMoveReceipt = {
  moved: boolean
  checked: boolean
  to: string
  kind: 'worktree' | 'folder'
  path: string | null
  branch: string | null
  chats: { moved: number; failed: string[] }
  terminals: number
  sourceRemoved: boolean
  warnings: string[]
}

function receiptText(value: WorkspaceMoveReceipt): string {
  if (value.checked) {
    return `${value.to} can take this workspace; nothing moved.`
  }
  const lines = [
    `Moved the workspace to ${value.to}: ${value.path ?? ''}${value.branch ? ` on branch ${value.branch}` : ''}.`,
    `Chats moved: ${value.chats.moved}. Terminals opened there: ${value.terminals}.`,
    value.sourceRemoved
      ? 'The workspace was removed from where it was.'
      : 'The workspace was kept where it was.',
    ...value.chats.failed.map((reason) => `A chat did not move: ${reason}`),
    ...value.warnings
  ]
  return lines.join('\n')
}

export const WORKTREE_MOVE_HANDLERS: Record<string, CommandHandler> = {
  'worktree move': async ({ flags, client, cwd, json }) => {
    const worktree = await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    const from = getOptionalStringFlag(flags, 'from')
    const repo = getOptionalStringFlag(flags, 'repo')
    const result = await client.call<WorkspaceMoveReceipt>(
      'orchestration.workspaceMove',
      {
        worktree,
        to: getRequiredStringFlag(flags, 'to'),
        ...(from ? { from } : {}),
        ...(repo ? { repo } : {}),
        ...(flags.get('force') === true ? { force: true } : {}),
        ...(flags.get('dry-run') === true ? { dryRun: true } : {})
      },
      { timeoutMs: WORKTREE_MOVE_TIMEOUT_MS }
    )
    printResult(result, json, receiptText)
  }
}
