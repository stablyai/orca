import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { TerminalReport } from '../ingest/terminal-status-event'
import type { ProgramResumeSession } from './program-resume-session'

type Report = { session: ProgramResumeSession | null }

/** The conversation each pane's program named over OSC 7577, and whether a program or a hook named
 *  the one its row holds. */
export class ProgramSessions {
  private readonly reported = new Map<string, Report>()
  private readonly namers = new Map<string, { id: string; byProgram: boolean }>()

  /** Starts a pane's next report; the returned write is refused once a newer one started. */
  begin(paneKey: string): (session: ProgramResumeSession | null) => boolean {
    const entry: Report = { session: null }
    this.reported.set(paneKey, entry)
    return (session) => {
      if (this.reported.get(paneKey) !== entry) {
        return false
      }
      entry.session = session
      return true
    }
  }

  /** The session a terminal report's row keeps or gains; only a running program's own names one. */
  sessionForReport(
    { event, paneKey, payload, previous }: TerminalReport,
    recorded: AgentProviderSessionMetadata | undefined
  ): AgentProviderSessionMetadata | undefined {
    return event.fromProgramStatus && !event.fromEndedProgram
      ? this.sessionFor(paneKey, payload.agentType, recorded, previous?.observation?.origin)
      : recorded
  }

  /** The session a program's row should hold: only one no hook named gives way to the program's. */
  sessionFor(
    paneKey: string,
    agentType: string | undefined,
    recorded: AgentProviderSessionMetadata | undefined,
    recordedOrigin: string | undefined
  ): AgentProviderSessionMetadata | undefined {
    if (recorded && !this.namedByProgram(paneKey, recorded.id, recordedOrigin)) {
      return recorded
    }
    const session = this.reported.get(paneKey)?.session
    // The same conversation keeps the fuller identity its launch recorded.
    if (!session || session.agent !== agentType || session.providerSession.id === recorded?.id) {
      return recorded
    }
    this.namers.set(paneKey, { id: session.providerSession.id, byProgram: true })
    return session.providerSession
  }

  /** `origin` is of the row holding the session; later rows of other origins keep the answer. */
  private namedByProgram(paneKey: string, id: string, origin: string | undefined): boolean {
    const known = this.namers.get(paneKey)
    if (known?.id === id) {
      return known.byProgram
    }
    const byProgram = origin !== 'hook'
    this.namers.set(paneKey, { id, byProgram })
    return byProgram
  }

  forget(paneKey: string): void {
    this.reported.delete(paneKey)
    this.namers.delete(paneKey)
  }

  move(from: string, toPaneKey: string): void {
    const session = this.reported.get(from)
    const namer = this.namers.get(from)
    this.forget(from)
    if (session) {
      this.reported.set(toPaneKey, session)
    }
    if (namer) {
      this.namers.set(toPaneKey, namer)
    }
  }

  clear(): void {
    this.reported.clear()
    this.namers.clear()
  }
}
