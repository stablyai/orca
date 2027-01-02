import { RuntimeClientError } from '../runtime/connection/types'
import type { AutomationWorkspaceMode } from '#shared/automations/automation-definition'

export function getAutomationSetupFlag(
  flags: Map<string, string | boolean>
): 'run' | 'skip' | undefined {
  if (!flags.has('setup')) {
    return undefined
  }
  const value = flags.get('setup')
  if (value === 'run' || value === 'skip') {
    return value
  }
  throw new RuntimeClientError('invalid_argument', '--setup must be run or skip.')
}

// The cwd note applies only when create fell back to the current worktree.
export function assertNewWorktreeFlagsApply(
  given: { setupDecision?: 'run' | 'skip'; baseBranch?: string | null },
  mode: AutomationWorkspaceMode | undefined,
  { createFlags, isBot }: { createFlags?: Map<string, string | boolean>; isBot?: boolean }
): void {
  // An empty --base-branch only clears the saved branch, so it fits every automation.
  const flag =
    given.setupDecision !== undefined ? '--setup' : given.baseBranch ? '--base-branch' : undefined
  if (!flag || mode !== 'existing') {
    return
  }
  if (isBot) {
    throw new RuntimeClientError(
      'invalid_argument',
      `${flag} cannot be used with a bot automation; it runs in the bot's own folder.`
    )
  }
  const cwdDefault =
    createFlags && !createFlags.has('workspace') && !createFlags.has('workspace-mode')
  throw new RuntimeClientError(
    'invalid_argument',
    `${flag} only applies to automations that create a new worktree per run, but this one runs in an existing worktree${cwdDefault ? ' (with no target, create uses the current worktree)' : ''}. Pass --workspace-mode new-per-run or omit ${flag}.`
  )
}
