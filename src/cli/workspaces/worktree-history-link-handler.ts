import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { getRequiredWorktreeSelector } from '../workspace-selection/workspace-selector'
import { formatWorktreeShow } from './workspace-format'
import { printResult } from '../output/command-result-output'

export const WORKTREE_HISTORY_HANDLERS: Record<string, CommandHandler> = {
  'worktree link-history': async ({ flags, client, cwd, json }) => {
    const result = await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.linkHistory', {
      worktree: await getRequiredWorktreeSelector(flags, 'worktree', cwd, client),
      formerPath: getRequiredStringFlag(flags, 'former-path')
    })
    printResult(result, json, formatWorktreeShow)
  }
}
