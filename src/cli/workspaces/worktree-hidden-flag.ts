import { RuntimeClientError } from '../runtime/connection/types'
import { isWorktreeHidden } from '../../shared/worktree/visibility/hidden-worktrees'

/** `--hide` stamps the workspace hidden from the sidebar; `--unhide` lists it again. */
export function getWorktreeHiddenFlags(
  flags: Map<string, string | boolean>,
  now: () => number = Date.now
): { hiddenAt?: number | null } {
  const hide = flags.get('hide')
  const unhide = flags.get('unhide')
  for (const [name, value] of [
    ['hide', hide],
    ['unhide', unhide]
  ] as const) {
    if (typeof value === 'string') {
      throw new RuntimeClientError('invalid_argument', `--${name} takes no value.`)
    }
  }
  if (hide === true && unhide === true) {
    throw new RuntimeClientError('invalid_argument', 'Choose either --hide or --unhide, not both.')
  }
  if (hide === true) {
    return { hiddenAt: now() }
  }
  return unhide === true ? { hiddenAt: null } : {}
}

/** An older host strips the field and still answers ok; its answered row shows whether it took. */
export function assertWorktreeHiddenApplied(
  requested: { hiddenAt?: number | null },
  answered: { hiddenAt?: number | null }
): void {
  if (requested.hiddenAt === undefined) {
    return
  }
  if (isWorktreeHidden(answered) !== (requested.hiddenAt !== null)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'Update Orca on the computer that owns this worktree to hide it from the sidebar. Any other changes in this command were saved.'
    )
  }
}
