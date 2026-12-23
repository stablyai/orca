import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { getRequiredWorktreeSelector } from '../workspace-selection/workspace-selector'

export const terminalDismissHandler: CommandHandler = async ({ flags, client, cwd, json }) => {
  if (flags.get('all-done') !== true) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Dismissing agent rows requires --all-done: terminal dismiss --worktree <selector> --all-done'
    )
  }
  try {
    const result = await client.call<{ dismissed: string[] }>('terminal.dismissFinished', {
      worktree: await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    })
    printResult(result, json, (value) =>
      value.dismissed.length === 1
        ? 'Dismissed 1 finished agent row.'
        : `Dismissed ${value.dismissed.length} finished agent rows.`
    )
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host does not support dismissing agent rows yet. Update Orca on the host and try again.'
      )
    }
    throw error
  }
}
