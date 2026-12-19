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
  return terminal.connected ? 'live' : 'cannot-tell'
}

export function toSession(record: SessionRecord): RunSession {
  return { id: record.id, ticketId: record.ticketId, workspacePath: record.workspacePath }
}

export function promptFor({ ticket, project, step }: RunRequest): string {
  const commit = project.repo ? '\n\nCommit your work on the current branch. Do not push.' : ''
  return `Step: ${step.name}\n\n${ticket.title}\n\n${ticket.body}${commit}`.replaceAll('\0', '')
}
