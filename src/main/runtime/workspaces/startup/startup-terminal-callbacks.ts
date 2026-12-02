import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { RuntimeManagedWorktreeCreateArgs } from '../creation/runtime-managed-worktree-create-types'
import type { RuntimeLocalWorktreeTerminalPorts } from './runtime-local-worktree-terminal-startup'
import type {
  WorktreeStartupDraftPaste,
  WorktreeStartupFollowup
} from './runtime-worktree-agent-startup'

/**
 * The steps after a startup terminal spawned. Each is warn-only and runs on its own: one that
 * throws never skips the others, nor makes the spawned terminal count as failed or be retried.
 */
export function runStartupTerminalCallbacks(
  terminal: RuntimeTerminalCreate,
  steps: {
    onStartupTerminalCreated?: RuntimeManagedWorktreeCreateArgs['onStartupTerminalCreated']
    draftPaste?: WorktreeStartupDraftPaste
    startupFollowup?: WorktreeStartupFollowup
  },
  ports: Pick<RuntimeLocalWorktreeTerminalPorts, 'pasteDraft' | 'sendFollowup'>
): void {
  const { onStartupTerminalCreated, draftPaste, startupFollowup } = steps
  const run = (name: string, step: () => void): void => {
    try {
      step()
    } catch (error) {
      console.warn(`[worktree-create] startup ${name} failed:`, error)
    }
  }
  if (onStartupTerminalCreated) {
    run('created callback', () => onStartupTerminalCreated(terminal))
  }
  if (draftPaste) {
    run('draft paste', () => ports.pasteDraft(terminal.handle, draftPaste))
  }
  if (startupFollowup) {
    run('follow-up', () => ports.sendFollowup(terminal.handle, startupFollowup, terminal))
  }
}
