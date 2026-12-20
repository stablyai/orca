import type { RunRequest, RunSession, SessionState } from '../../contracts'
import type { TerminalRow } from './orca-cli'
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

export function ticketSlug(ticket: { id: string; number: number }): string {
  return `ticket-${ticket.number}-${ticket.id.replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}`
}

export function ticketBranch(ticket: { id: string; number: number }): string {
  return `quibo/${ticketSlug(ticket)}`
}

export function toSession(record: SessionRecord): RunSession {
  return { id: record.id, ticketId: record.ticketId, workspacePath: record.workspacePath }
}

export function promptFor({ ticket, project, step }: RunRequest): string {
  const commit = project.repo ? '\n\nCommit your work on the current branch. Do not push.' : ''
  return `Step: ${step.name}\n\n${ticket.title}\n\n${ticket.body}${commit}`.replaceAll('\0', '')
}
