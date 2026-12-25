import { errorMessage } from '../../shared/errors/error-message'
import {
  parseWorkspaceTarget,
  type WorkspaceProviderTarget
} from '../../shared/worktree/creation/workspace-provider-target'
import { getRequiredStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'

export function readWorktreeCreateOn(
  flags: Map<string, string | boolean>
): WorkspaceProviderTarget | undefined {
  if (!flags.has('on')) {
    return undefined
  }
  const raw = getRequiredStringFlag(flags, 'on')
  let target: ReturnType<typeof parseWorkspaceTarget>
  try {
    target = parseWorkspaceTarget(raw)
  } catch (error) {
    throw new RuntimeClientError('invalid_argument', errorMessage(error))
  }
  if (typeof target !== 'string') {
    return target
  }
  if (flags.has('host') && flags.get('host') !== target) {
    throw new RuntimeClientError('invalid_argument', '--on and --host select different hosts.')
  }
  if (flags.has('repo')) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use --project with --on to select an existing host, or pass --repo by itself.'
    )
  }
  flags.set('host', target)
  flags.delete('on')
  return undefined
}
