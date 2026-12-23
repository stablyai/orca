import type { RunRequest, RunSession, SessionState } from '../../contracts'
import type { AgentRow, TerminalRow } from './orca-cli'
import type { SessionRecord } from './session-records'

export function stateOf(terminal: TerminalRow | undefined): SessionState {
  // A missing terminal proves nothing: handles change when Orca restarts.
  if (!terminal) {
    return 'cannot-tell'
  }
  if (terminal.exitCause) {
    return terminal.exitCause.kind === 'unknown' ? 'cannot-tell' : 'dead'
  }
  // Why: after a restart the host can prove an exit it no longer has a cause for.
  if (terminal.verdict === 'exited') {
    return 'dead'
  }
  return terminal.connected ? 'live' : 'cannot-tell'
}

// Why: an Orca restart reissues handles but keeps the pane (tab and leaf ids).
export function terminalOf(
  terminals: TerminalRow[],
  record: SessionRecord
): TerminalRow | undefined {
  return (
    terminals.find((entry) => entry.handle === record.terminalHandle) ??
    terminals.find((entry) => `${entry.tabId}:${entry.leafId}` === record.paneKey)
  )
}

/** The run's own agent, unless Orca restored its row without confirming it. */
export function agentOf(
  worktrees: { worktreeId: string; agents: AgentRow[] }[],
  record: SessionRecord
): AgentRow | undefined {
  return worktrees
    .find((entry) => entry.worktreeId === record.worktreeId)
    ?.agents.find(
      (entry) =>
        !entry.restoredUnconfirmed &&
        (entry.address === record.terminalHandle || entry.paneKey === record.paneKey)
    )
}

export function ticketSlug(ticket: { id: string; number: number }): string {
  return `ticket-${ticket.number}-${ticket.id.replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}`
}

export function ticketBranch(ticket: { id: string; number: number }): string {
  return `quibo/${ticketSlug(ticket)}`
}

export function toSession(record: SessionRecord): RunSession {
  return {
    id: record.id,
    ticketId: record.ticketId,
    workspacePath: record.workspacePath,
    ...(record.waiting && !record.result ? { waiting: true } : {})
  }
}

// Heredocs and zsh-only syntax make agents stop at permission prompts nobody is there to answer.
const SHELL_RULE =
  'Use plain POSIX shell syntax in commands. Create and edit files with your file tools, not with ' +
  'heredocs or shell redirection.'

const COMMIT_RULE =
  'Commit your work on the current branch. Do not push: Quibo pushes it and opens the pull request ' +
  'after you finish. Your last message becomes its description, so describe the change there and ' +
  'leave out pushing and the pull request.'

export function promptFor({ ticket, project, step, sections = [] }: RunRequest): string {
  const commit = project.repo ? `\n\n${COMMIT_RULE}` : ''
  const role = step.role ? `Role: ${step.role}\n\n` : ''
  const instructions = step.instructions ? `${step.instructions.trim()}\n\nTicket:\n\n` : ''
  const text = `Step: ${step.name}\n\n${role}${instructions}${ticket.title}\n\n${ticket.body}${commit}\n\n${SHELL_RULE}`
  return [text, ...sections].join('\n\n').replaceAll('\0', '')
}
