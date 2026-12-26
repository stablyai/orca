import { MAX_PANE_KEY_LEN } from '#shared/agent-hook-listener/listener-limits'
import type { ProgramResumeChange } from '#shared/program-resume/command'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { AgentEndings } from '../exits/agent-endings'
import { endedPresenceOf } from '../exits/agent-exit-evidence'
import type { PaneAgents } from '../panes/pane-agents'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { StatusPersistence } from '../persistence/status-persistence'
import type { PaneProgramStatus } from '../program-status/pane-program-status'
import {
  readProgramResumeSession,
  type ProgramResumeSession
} from '../program-status/program-resume-session'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { StatusPublisher } from '../rows/status-publisher'
import type { StatusRowCommits } from '../rows/status-row-commits'

/** Names a pane's conversation from its program's verified OSC 7577 command where no hook has.
 *  Only a user's quit, the program's own withdrawal and then its exit, takes one away. */
export class ProgramResumeIngest {
  constructor(
    private readonly parts: {
      rows: Pick<HookStatusRows, 'get' | 'write'>
      aliases: Pick<PaneKeyAliases, 'resolve'>
      programStatus: Pick<PaneProgramStatus, 'sessions'>
      agents: Pick<PaneAgents, 'identityOf'>
      endings: Pick<AgentEndings, 'noteUserEnded' | 'recordExit'>
      commits: Pick<StatusRowCommits, 'commit'>
      persistence: Pick<StatusPersistence, 'schedule'>
      publisher: Pick<StatusPublisher, 'publishIdentity'>
    }
  ) {}

  async ingest(reportedPaneKey: string, { command, quit }: ProgramResumeChange): Promise<void> {
    const paneKey = this.parts.aliases.resolve(reportedPaneKey.trim())
    if (paneKey.length > MAX_PANE_KEY_LEN || !parsePaneKey(paneKey)) {
      return
    }
    const { sessions } = this.parts.programStatus
    // Claimed before the read below, so a later report always wins.
    const accept = sessions.begin(paneKey)
    if (quit) {
      const ended = await readProgramResumeSession(quit)
      if (ended) {
        this.retireQuit(paneKey, ended)
      }
    }
    const session = command && (await readProgramResumeSession(command))
    const row = this.parts.rows.get(paneKey)
    if (
      !session ||
      !accept(session) ||
      !row ||
      row.providerSessionOnly ||
      row.structuredHost ||
      row.agentPresence?.ended
    ) {
      return
    }
    const providerSession = sessions.sessionFor(
      paneKey,
      row.payload.agentType,
      row.providerSession,
      row.observation?.origin
    )
    if (!providerSession || providerSession === row.providerSession) {
      return
    }
    const next = { ...row, providerSession }
    if (this.parts.rows.write(next)) {
      this.parts.commits.commit(row, next)
      this.parts.persistence.schedule()
      this.parts.publisher.publishIdentity(next)
    }
  }

  private retireQuit(paneKey: string, { agent, providerSession }: ProgramResumeSession): void {
    const status = this.parts.agents.identityOf(paneKey)?.status
    if (status?.providerSession?.id !== providerSession.id) {
      return
    }
    this.parts.endings.noteUserEnded(paneKey)
    // Recorded here: a program that takes its row down as it leaves gets no other exit.
    const row = this.parts.rows.get(paneKey)
    const ended = row ? endedPresenceOf(row) : { agent, ended: true as const }
    this.parts.endings.recordExit(paneKey, ended, status)
  }
}
