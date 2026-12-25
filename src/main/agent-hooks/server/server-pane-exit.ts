import type { AgentProcessPresence } from '../../../shared/agent-status/process/agent-process-presence'
import { isSystemSessionEnding } from '../../crash-reporting/process-exits/expected-teardown-state'
import { isHostShuttingDown } from '../../startup/quit/host-shutdown-state'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { WithAgentStatusObservation } from '../../../shared/agent-status/contracts/agent-status-observation'
import { recordAgentExit } from './agent-exit-evidence'
import type { PaneAgentIdentity } from './pane-agent-identity'
import { AgentHookServerState } from './server-state'
import {
  repeatsUserEndedExit,
  USER_END_PROOF_WINDOW_MS,
  UserEndedAgents
} from './user-ended-agents'

// Windows sends query-session-end before session-end; expire the pause so a canceled shutdown recovers.
const SYSTEM_SESSION_QUERY_END_WINDOW_MS = 15_000

/** Records each agent exit, and retires the pane's saved resume only for one its user chose. */
export abstract class AgentHookServerPaneExit extends AgentHookServerState {
  private systemSessionQueryEndedAt = 0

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
  protected recordPaneAgentExit(
    paneKey: string,
    endedPresence: AgentProcessPresence,
    status = this.paneAgentIdentity(paneKey)?.status,
    /** False when the pane ran only a client: no unchosen end leaves a conversation to resume. */
    ownsConversation = true
  ): AgentProcessPresence {
    const paneKeys = this.paneKeysWithAliases(paneKey)
    const exitedAt = Date.now()
    // The agent's presence ends either way; only a user's end retires its conversation.
    const prior = this.agentExitedAtByPaneKey.get(this.resolvePaneKeyAlias(paneKey))
    const repeat = repeatsUserEndedExit(prior, endedPresence, exitedAt)
    const proof = this.userEndedAgents.take(paneKeys, exitedAt)
    const userEnded =
      repeat || proof === 'explicit' || (!this.isEnding(exitedAt) && proof === 'mark')
    const { resumeKept: _kept, ...presence } = endedPresence
    const ended: AgentProcessPresence =
      userEnded || !ownsConversation ? presence : { ...presence, resumeKept: true }
    recordAgentExit(this.agentExitedAtByPaneKey, paneKeys, ended, exitedAt)
    // A repeat's resume was retired by its first record.
    if (userEnded && !repeat) {
      this.retirePaneResume(paneKeys, status, exitedAt)
    } else {
      this.scheduleStatusPersist()
    }
    return ended
  }

  /** Whether a running program's report replaces the pane's row rather than updating it, which
   *  would keep an ended agent's presence, session, cancelled turn and children. It replaces the
   *  row of an agent that ended, and the hidden row a retired pane kept for resume: whether that
   *  agent still runs is unproven, and an unknown conversation is safer than the wrong one. */
  protected takesOverEndedAgentRow(paneKey: string, retired: boolean): boolean {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this server stores enriched accepted rows in the listener's base-typed cache.
    const row = this.state.lastStatusByPaneKey.get(paneKey) as
      | (AgentHookEventPayload & WithAgentStatusObservation)
      | undefined
    const keptForResume = row?.providerSessionOnly === true
    // A launch seed names the conversation of the run now reporting, even one seeded in the
    // millisecond its predecessor's exit was recorded.
    const seeded =
      keptForResume && row.observation?.origin === 'launch' && !row.agentPresence?.ended
    // Why the cheap reads first: this runs on every live report, and few panes hold an exit.
    const exit = this.agentExitedAtByPaneKey.get(paneKey)
    const ended =
      row !== undefined &&
      !seeded &&
      (row.agentPresence?.ended || exit !== undefined) &&
      this.paneAgentIdentity(paneKey, null)?.ended === true
    // An exit recorded this millisecond would read the successor's row as ended too.
    if (exit && exit.at >= Date.now()) {
      this.forgetAgentExit(paneKey)
    }
    return ended || (retired && keptForResume && !seeded)
  }

  /** Users' quits seen before their agents' exits were recorded. */
  protected readonly userEndedAgents = new UserEndedAgents()

  protected paneKeysWithAliases(paneKey: string): Set<string> {
    const stable = this.resolvePaneKeyAlias(paneKey)
    const aliases = [...this.legacyPaneKeyAliases].filter(([, a]) => a.stablePaneKey === stable)
    return new Set([stable, paneKey, ...aliases.map(([aliasKey]) => aliasKey)])
  }

  /** A pane main closed still has a resume in every live window. Forget its exact session,
   *  including the old numeric keys, before provider teardown clears that identity. */
  retireUserClosedPaneResume(paneKey: string): void {
    if (this.resolvePaneKeyAlias(paneKey) !== paneKey || this.preservesStoppingAgent(paneKey)) {
      return
    }
    this.retirePaneResume(
      this.paneKeysWithAliases(paneKey),
      this.paneAgentIdentity(paneKey)?.status,
      Date.now()
    )
  }

  protected retirePaneResume(
    paneKeys: Set<string>,
    status: PaneAgentIdentity['status'] | undefined,
    exitedAt: number
  ): void {
    for (const key of paneKeys) {
      const saved = this.terminalPaneLifecycle?.retireSavedRecord?.(key, exitedAt)
      const agent = status?.agentType ?? saved?.agent
      const providerSession = status?.providerSession ?? saved?.providerSession
      if (agent && providerSession) {
        this.emitPaneStatusCleared({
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
    this.scheduleStatusPersist()
  }

  /** An end hook, local or relayed, that names a user's quit ends the conversation too. */
  protected noteQuitHook(paneKey: string, hook: { endedByUser?: true }): void {
    if (hook.endedByUser) {
      this.noteUserEndedAgent(paneKey, 0, { explicitQuit: true })
    }
  }

  /** A user ended the pane's agent: its quit hook, or its shell's 0 or 130 command mark. Retires
   *  the resume an exit recorded moments ago kept (its probe can beat the mark), else the next's.
   *  `commandStartedAt`: when the marked command started; one started after the exit (`ls` after
   *  a kill) is not the agent's. Answers whether it took back a kept resume. */
  noteUserEndedAgent(
    paneKey: string,
    commandStartedAt = 0,
    options?: { explicitQuit?: boolean }
  ): boolean {
    const now = Date.now()
    const explicitQuit = options?.explicitQuit === true
    if (explicitQuit) {
      this.clearSystemSessionQueryEnding()
    } else if (this.isEnding(now)) {
      // An end while the app or OS session is ending is not its user's.
      return false
    }
    const exit = this.agentExitedAtByPaneKey.get(this.resolvePaneKeyAlias(paneKey))
    if (
      exit?.resumeKept &&
      now - exit.at <= USER_END_PROOF_WINDOW_MS &&
      commandStartedAt < exit.at
    ) {
      const { resumeKept: _kept, ...retired } = exit
      recordAgentExit(this.agentExitedAtByPaneKey, exit.paneKeys, retired, exit.at)
      this.retirePaneResume(exit.paneKeys, this.paneAgentIdentity(paneKey)?.status, exit.at)
      return true
    }
    // Only a live agent's end: a later command's mark is not its agent's quit.
    if (this.paneAgentIdentity(paneKey)?.ended === false) {
      this.userEndedAgents.note(this.paneKeysWithAliases(paneKey), now, explicitQuit)
    }
    return false
  }
}
