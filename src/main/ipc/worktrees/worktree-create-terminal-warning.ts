import { terminalStartFailureWarning } from '../../../shared/terminal/pty/lifecycle/terminal-start-failure-cause'
import {
  appendCreateWarning,
  joinWarningsWithAlsoLowercased,
  type CreateWarning
} from '../../../shared/worktree/creation/create-warning-details'

/** The local create's joiner: later sentences follow "Also", lowercased. */
export const appendWorktreeCreateWarning = joinWarningsWithAlsoLowercased

/** A startup or setup terminal that failed during a local create, in its legacy sentence and typed. */
export function appendWorktreeTerminalFailure(
  acc: CreateWarning,
  terminal: 'startup' | 'setup',
  worktreePath: string,
  error: unknown,
  agent?: string
): CreateWarning {
  const { legacyMessage, item } = terminalStartFailureWarning(error, {
    terminal,
    worktreePath,
    ...(agent ? { agent } : {})
  })
  // Legacy bytes: the setup sentence has always started lowercase, even alone.
  const verb = terminal === 'startup' ? 'Failed' : 'failed'
  const next = appendCreateWarning(
    acc,
    `${verb} to create the ${terminal} terminal for ${worktreePath}: ${legacyMessage}`,
    item,
    appendWorktreeCreateWarning
  )
  console.warn(`[worktree-create] ${next.warning}`)
  return next
}
