import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { terminalStartFailureWarning } from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure-cause'
import {
  appendCreateWarning,
  type CreateWarning
} from '../../../../shared/worktree/creation/create-warning-details'

/** Appends one terminal's start failure in the legacy sentence form, with its typed item. */
export function appendTerminalStartFailure(
  acc: CreateWarning,
  path: string,
  kind: 'startup' | 'initial',
  error: unknown,
  agent?: TuiAgent
): CreateWarning {
  const { legacyMessage, item } = terminalStartFailureWarning(error, {
    terminal: kind,
    worktreePath: path,
    agent
  })
  const next = appendCreateWarning(
    acc,
    `failed to create the ${kind} terminal for ${path}: ${legacyMessage}`,
    item,
    joinTerminalFailure
  )
  console.warn(`[worktree-create] ${next.warning}`)
  return next
}

function joinTerminalFailure(current: string | undefined, failure: string): string {
  return current ? `${current} Also ${failure}` : `${failure[0].toUpperCase()}${failure.slice(1)}`
}
