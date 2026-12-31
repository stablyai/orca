import type { AgentProcessPresence } from '#shared/agent-status/process/agent-process-presence'
import { isSystemSessionEnding } from '../../../crash-reporting/process-exits/expected-teardown-state'
import { isHostShuttingDown } from '../../../host/host-shutdown-state'
import type { PaneAgentIdentity } from '../panes/pane-agent-identity'
import type { PaneAgents } from '../panes/pane-agents'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { TerminalPaneHost } from '../panes/terminal-pane-host'
import type { StatusPersistence } from '../persistence/status-persistence'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { StatusRowCommits } from '../rows/status-row-commits'
import type { StatusSubscribers } from '../rows/status-subscribers'
import type { PaneWaitReasons } from '../wait-reason/pane-wait-reasons'
import type { AgentExitEvidence } from './agent-exit-evidence'
import type { AgentExits } from './agent-exits'
import {
  repeatsUserEndedExit,
  USER_END_PROOF_WINDOW_MS,
  UserEndedAgents
} from './user-ended-agents'

// Windows sends query-session-end before session-end; expire the pause so a canceled shutdown recovers.
const SYSTEM_SESSION_QUERY_END_WINDOW_MS = 15_000

/** Records each agent exit, and retires the pane's saved resume only for one its user chose. */
export class AgentEndings {
  private systemSessionQueryEndedAt = 0
  /** Users' quits seen before their agents' exits were recorded. */
  private readonly userEndedAgents = new UserEndedAgents()

  constructor(
    private readonly parts: {
      rows: Pick<HookStatusRows, 'get' | 'write'>
      aliases: Pick<PaneKeyAliases, 'resolve' | 'withAliases'>
      agents: Pick<PaneAgents, 'identityOf' | 'preservesStoppingAgent'>
      exits: Pick<AgentExits, 'get' | 'record'>
      terminals: Pick<TerminalPaneHost, 'lifecycle'>
      commits: Pick<StatusRowCommits, 'commit'>
      persistence: Pick<StatusPersistence, 'schedule'>
      subscribers: Pick<StatusSubscribers, 'emitPaneCleared'>
      waitReasons?: Pick<PaneWaitReasons, 'forget'>
    }
  ) {}

  noteSystemSessionQueryEnding(now = Date.now()): void {
    this.systemSessionQueryEndedAt = now
  }

  clearSystemSessionQueryEnding(): void {
    if (!isHostShuttingDown() && !isSystemSessionEnding()) {
      this.systemSessionQueryEndedAt = 0
    }
  }

  private isEnding(now = Date.now()): boolean {
    return (
      isHostShuttingDown() ||
      isSystemSessionEnding() ||
      (this.systemSessionQueryEndedAt > 0 &&
        now >= this.systemSessionQueryEndedAt &&
        now - this.systemSessionQueryEndedAt < SYSTEM_SESSION_QUERY_END_WINDOW_MS)
    )
  }

  /** Answers the ended presence to save, marked when the exit kept the pane's resume. */
  recordExit(
    paneKey: string,
    endedPresence: AgentProcessPresence,
    status = this.parts.agents.identityOf(paneKey)?.status,
    /** False when the pane ran only a client: no unchosen end leaves a conversation to resume. */
    ownsConversation = true
  ): AgentProcessPresence {
    const paneKeys = this.parts.aliases.withAliases(paneKey)
    for (const key of paneKeys) {
      this.parts.waitReasons?.forget(key)
    }
    const exitedAt = Date.now()
    // The agent's presence ends either way; only a user's end retires its conversation.
    const prior = this.parts.exits.get(this.parts.aliases.resolve(paneKey))
    const repeat = repeatsUserEndedExit(prior, endedPresence, exitedAt)
    const proof = this.userEndedAgents.take(paneKeys, exitedAt)
    const userEnded =
      repeat || proof === 'explicit' || (!this.isEnding(exitedAt) && proof === 'mark')
    const { resumeKept: _kept, ...presence } = endedPresence
    const ended: AgentProcessPresence =
      userEnded || !ownsConversation ? presence : { ...presence, resumeKept: true }
    this.parts.exits.record(paneKeys, ended, exitedAt)
    // A repeat's resume was retired by its first record.
    if (userEnded && !repeat) {
      this.retirePaneResume(paneKeys, status, exitedAt)
    } else {
      this.parts.persistence.schedule()
    }
    return ended
  }

  /** A pane main closed still has a resume in every live window. Forget its exact session,
   *  including the old numeric keys, before provider teardown clears that identity. */
  retireClosedPaneResume(paneKey: string): void {
    if (
      this.parts.aliases.resolve(paneKey) !== paneKey ||
      this.parts.agents.preservesStoppingAgent(paneKey)
    ) {
      return
    }
    this.retirePaneResume(
      this.parts.aliases.withAliases(paneKey),
      this.parts.agents.identityOf(paneKey)?.status,
      Date.now()
    )
    // Its shell can run on after its agent, as when only the conversation was deleted.
    this.forgetKeptExit(this.parts.exits.get(paneKey))
    this.forgetKeptResume(paneKey)
  }

  private retirePaneResume(
    paneKeys: Set<string>,
    status: PaneAgentIdentity['status'] | undefined,
    exitedAt: number
  ): void {
    for (const key of paneKeys) {
      const saved = this.parts.terminals.lifecycle?.retireSavedRecord?.(key, exitedAt)
      const agent = status?.agentType ?? saved?.agent
      const providerSession = status?.providerSession ?? saved?.providerSession
      if (agent && providerSession) {
        this.parts.subscribers.emitPaneCleared({
          paneKey: key,
          refusedResume: {
            agent,
            providerSession,
            ...(status
              ? {
                  expectedStatus: {
                    paneKey: key,
                    receivedAt: status.receivedAt,
                    stateStartedAt: status.stateStartedAt
                  }
                }
              : {}),
            ...(saved && saved.updatedAt <= exitedAt
              ? {
                  expectedSavedRecord: {
                    paneKey: key,
                    capturedAt: saved.capturedAt,
                    updatedAt: saved.updatedAt
                  }
                }
              : {})
          }
        })
      }
    }
    this.parts.persistence.schedule()
  }

  /** An end hook, local or relayed, that names a user's quit ends the conversation too. */
  noteQuitHook(paneKey: string, hook: { endedByUser?: true }): void {
    if (hook.endedByUser) {
      this.noteUserEnded(paneKey, 0, { explicitQuit: true })
    }
  }

  /** A user ended the pane's agent: its quit hook, or its shell's 0 or 130 command mark. Retires
   *  the resume an exit recorded moments ago kept (its probe can beat the mark), else the next's.
   *  `commandStartedAt`: when the marked command started; one started after the exit (`ls` after
   *  a kill) is not the agent's. */
  noteUserEnded(paneKey: string, commandStartedAt = 0, options?: { explicitQuit?: boolean }): void {
    const now = Date.now()
    const explicitQuit = options?.explicitQuit === true
    if (explicitQuit) {
      this.clearSystemSessionQueryEnding()
    } else if (this.isEnding(now)) {
      // An end while the app or OS session is ending is not its user's.
      return
    }
    const exit = this.parts.exits.get(this.parts.aliases.resolve(paneKey))
    if (
      exit?.resumeKept &&
      now - exit.at <= USER_END_PROOF_WINDOW_MS &&
      commandStartedAt < exit.at
    ) {
      this.forgetKeptExit(exit)
      this.retirePaneResume(exit.paneKeys, this.parts.agents.identityOf(paneKey)?.status, exit.at)
      this.forgetKeptResume(this.parts.aliases.resolve(paneKey))
      return
    }
    // Only a live agent's end: a later command's mark is not its agent's quit.
    if (this.parts.agents.identityOf(paneKey)?.ended === false) {
      this.userEndedAgents.note(this.parts.aliases.withAliases(paneKey), now, explicitQuit)
    }
  }

  private forgetKeptExit(exit: AgentExitEvidence | undefined): void {
    if (exit?.resumeKept) {
      const { resumeKept: _kept, ...retired } = exit
      this.parts.exits.record(exit.paneKeys, retired, exit.at)
    }
  }

  /** A late proof also takes back the resume the exit's saved row kept. */
  private forgetKeptResume(paneKey: string): void {
    const row = this.parts.rows.get(paneKey)
    if (row?.agentPresence?.resumeKept) {
      const { resumeKept: _kept, ...presence } = row.agentPresence
      const retired = { ...row, agentPresence: presence }
      this.parts.rows.write(retired, 'main-status-cleanup')
      this.parts.commits.commit(row, retired)
      this.parts.persistence.schedule()
    }
  }
}
