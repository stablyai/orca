import { access } from 'node:fs/promises'
import { OrcaRuntimeWithAntigravityRunningPaneAccountMove } from './antigravity-running-pane-account-move'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  isResumableTuiAgent,
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { normalizeMcpAgentId } from '../../../../shared/mcp-servers/mcp-servers'
import { readAgentPaneForeground } from './agent-pane-foreground-read'
import { isShellProcess } from '../../../../shared/agent-status/process/shell-process-detection'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { terminalMcpPanes } from '../../../mcp-servers/terminal/terminal-mcp-panes'
import type { TerminalMcpPaneLaunch } from '../../../mcp-servers/terminal/terminal-mcp-launch'

type StaleTerminalSession = { agent: TuiAgent; providerSession: AgentProviderSessionMetadata }

type StaleTerminal = {
  pty: RuntimePtyWorktreeRecord
  pane: TerminalMcpPaneLaunch
  /** Its agent's conversation, which a restart resumes; null when none is known. */
  session: StaleTerminalSession | null
  /** Live agent or child work is running in this pane; never restarted automatically. */
  busy: boolean
  /** Safe to stop and resume in place right now. */
  restartable: boolean
}

function isBusyAgentStatusRow(row: AgentStatusIpcPayload): boolean {
  if (row.providerSessionOnly || row.restoredUnconfirmed) {
    return false
  }
  return (
    row.state !== 'done' ||
    (row.mainAgent !== undefined && row.mainAgent.state !== 'done') ||
    (row.backgroundCommands?.length ?? 0) > 0 ||
    row.subagents?.some((subagent) => subagent.state !== 'idle') === true ||
    row.claudeTaskWakeupPending !== undefined
  )
}

function sessionHolderKey(session: StaleTerminalSession): string {
  return `${normalizeMcpAgentId(session.agent)}\0${session.providerSession.id}`
}

/** The agent the pane launched. A terminal that outlived the host's restart has no launch record
 *  until its pane reattaches, so the MCP record (which names the CLI it runs) stands in. */
function mcpTerminalAgent(
  pty: RuntimePtyWorktreeRecord,
  pane: TerminalMcpPaneLaunch
): TuiAgent | null {
  return pty.launchAgent ?? (isTuiAgent(pane.agent) ? pane.agent : null)
}

// Bound stale-pane transcript checks so large WSL fan-outs never saturate the 64-slot WSL FS gate.
const STALE_CHECKS_AT_ONCE = 2
// Each restart stops one terminal and starts its replacement; a few at a time keeps the host responsive.
const RESTARTS_AT_ONCE = 3

/** This host's own agent terminals still on an older MCP server list than the host's now, and
 *  restarting them in place, their conversation resumed. Chats pick a change up on their next turn. */
export abstract class OrcaRuntimeWithMcpStaleTerminals extends OrcaRuntimeWithAntigravityRunningPaneAccountMove {
  private async staleMcpTerminals(): Promise<StaleTerminal[]> {
    const live: { pty: RuntimePtyWorktreeRecord; pane: TerminalMcpPaneLaunch }[] = []
    const exited: string[] = []
    for (const [ptyId, pane] of await terminalMcpPanes.all()) {
      const pty = this.ptysById.get(ptyId)
      if (pty?.launchEvidence?.kind === 'gone') {
        exited.push(ptyId)
        continue
      }
      if (
        pty?.connected &&
        pty.connectionId === null &&
        !isRemoteRuntimePtyId(ptyId) &&
        pane.fingerprint !== null
      ) {
        live.push({ pty, pane })
      }
    }
    if (exited.length > 0) {
      terminalMcpPanes.forget(exited)
    }
    if (live.length === 0) {
      return []
    }
    // A pane's workspace and agent decide which servers it would get now.
    const { currentTerminalMcpFingerprints } =
      await import('../../../mcp-servers/terminal/terminal-mcp-launch')
    const current = await currentTerminalMcpFingerprints(live.map(({ pane }) => pane))
    const changed = live.filter(({ pane }) => {
      const now = current.get(pane) ?? null
      return now !== null && now !== pane.fingerprint
    })
    // Slots keep pane order whichever check finishes first.
    const slots: (Omit<StaleTerminal, 'restartable'> | null)[] = changed.map(() => null)
    let nextCheckIndex = 0
    const checkWorker = async (): Promise<void> => {
      while (nextCheckIndex < changed.length) {
        const index = nextCheckIndex++
        const entry = changed[index]!
        // After a main restart its launch evidence is unknown: a shell in front says the agent exited.
        if (await this.mcpTerminalShellInFront(entry.pty)) {
          continue
        }
        const agent = mcpTerminalAgent(entry.pty, entry.pane)
        const session = agent ? await this.mcpTerminalSession(entry.pty, entry.pane, agent) : null
        slots[index] = { ...entry, session, busy: this.isMcpTerminalBusy(entry.pty) }
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(STALE_CHECKS_AT_ONCE, changed.length) }, checkWorker)
    )
    const checked = slots.filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    const holders = this.liveSessionHolders()
    for (const { pty, session } of checked) {
      if (session) {
        this.addSessionHolder(holders, sessionHolderKey(session), pty.ptyId)
      }
    }
    return checked.map((entry) => ({
      ...entry,
      restartable:
        !entry.busy &&
        entry.session !== null &&
        !this.isAgentTeamsLead(entry.pty.ptyId) &&
        (holders.get(sessionHolderKey(entry.session))?.size ?? 0) <= 1 &&
        this.restartRefusalBeforeStop(entry.pty) === null
    }))
  }

  private addSessionHolder(holders: Map<string, Set<string>>, key: string, ptyId: string): void {
    const set = holders.get(key) ?? new Set<string>()
    set.add(ptyId)
    holders.set(key, set)
  }

  /** Every live local pane holding a provider session, so up-to-date panes block duplicate restarts. */
  private liveSessionHolders(): Map<string, Set<string>> {
    const holders = new Map<string, Set<string>>()
    for (const pty of this.ptysById.values()) {
      if (
        !pty.connected ||
        pty.connectionId !== null ||
        isRemoteRuntimePtyId(pty.ptyId) ||
        pty.launchEvidence?.kind === 'gone'
      ) {
        continue
      }
      const recorded = this.paneOfPty(pty).paneKey
      if (!recorded) {
        continue
      }
      for (const row of this.getAgentStatusRowsForPane(recorded)) {
        const session = normalizeAgentProviderSession(row.providerSession)
        const agent = row.agentType ?? pty.launchAgent
        if (session && agent) {
          this.addSessionHolder(holders, `${normalizeMcpAgentId(agent)}\0${session.id}`, pty.ptyId)
        }
      }
      const saved = this.getWorkspaceSessionForWorktree(pty.worktreeId)
        ?.sleepingAgentSessionsByPaneKey?.[recorded]
      const savedSession = normalizeAgentProviderSession(saved?.providerSession)
      if (saved && savedSession) {
        this.addSessionHolder(
          holders,
          `${normalizeMcpAgentId(saved.agent)}\0${savedSession.id}`,
          pty.ptyId
        )
      }
    }
    return holders
  }

  private isMcpTerminalBusy(pty: RuntimePtyWorktreeRecord): boolean {
    const recorded = this.paneOfPty(pty).paneKey
    if (!recorded) {
      return false
    }
    return this.getAgentStatusRowsForPane(recorded).some(isBusyAgentStatusRow)
  }

  private isAgentTeamsLead(ptyId: string): boolean {
    const handle = this.handleByPtyId.get(ptyId)
    return handle !== undefined && this.claudeAgentTeams.holdsHandle(handle)
  }

  /**
   * The count's read: the pane's cached foreground name, with no process scan, since it runs for
   * every stale terminal at once. A shell there means its agent exited; anything else is counted.
   * The cached name of a running agent can be its binary's (a version number), so whether the
   * agent itself is in front is read afresh only when a restart is about to stop it.
   */
  private async mcpTerminalShellInFront(pty: RuntimePtyWorktreeRecord): Promise<boolean> {
    const name = await this.ptyController?.getForegroundProcess(pty.ptyId).catch(() => null)
    return !!name && isShellProcess(name.replace(/^-/, ''))
  }

  /** Whether the pane's foreground process is the agent it launched, read afresh; unchecked when unreadable. */
  private async mcpTerminalAgentRunning(
    pty: RuntimePtyWorktreeRecord,
    agent: TuiAgent | null
  ): Promise<boolean | 'unchecked'> {
    if (!agent) {
      return 'unchecked'
    }
    const running = await readAgentPaneForeground(this.ptyController, pty.ptyId, agent)
    // An Agent Teams lead's restart would orphan its teammates: counted, never restarted.
    return running === 'team' ? 'unchecked' : running
  }

  private async isTranscriptAccessible(
    pty: RuntimePtyWorktreeRecord,
    pane: TerminalMcpPaneLaunch,
    transcriptPath: string
  ): Promise<boolean> {
    const wslDistro =
      (this.wslDistroByPtyId.get(pty.ptyId) ?? pty.wslDistro ?? pane.wslDistro)?.trim() || null
    const isWsl = Boolean(pty.isWsl || pane.wsl || wslDistro)
    if (!isWsl) {
      return access(transcriptPath).then(
        () => true,
        () => false
      )
    }
    if (!wslDistro) {
      return false
    }
    const { toHostReadableTranscriptPath } =
      await import('../../../native-chat/transcript-discovery/host-readable-transcript-path')
    return (
      (await toHostReadableTranscriptPath(transcriptPath, { wslDistro }).catch(() => null)) !== null
    )
  }

  private async mcpTerminalSession(
    pty: RuntimePtyWorktreeRecord,
    pane: TerminalMcpPaneLaunch,
    agent: TuiAgent | null
  ): Promise<StaleTerminal['session']> {
    const recorded = this.paneOfPty(pty).paneKey
    if (!agent || !isResumableTuiAgent(agent) || !recorded) {
      return null
    }
    const canonicalAgent = normalizeMcpAgentId(agent)
    const row = this.getAgentStatusRowsForPane(recorded).find(
      (candidate) =>
        candidate.agentType === agent ||
        (candidate.agentType !== undefined &&
          normalizeMcpAgentId(candidate.agentType) === canonicalAgent)
    )
    const saved = this.getWorkspaceSessionForWorktree(pty.worktreeId)
      ?.sleepingAgentSessionsByPaneKey?.[recorded]
    const providerSession =
      normalizeAgentProviderSession(row?.providerSession) ??
      normalizeAgentProviderSession(
        saved && normalizeMcpAgentId(saved.agent) === canonicalAgent
          ? saved.providerSession
          : undefined
      )
    if (!providerSession) {
      return null
    }
    // A conversation with no message yet has no transcript, and a resume of it finds nothing.
    const { transcriptPath } = providerSession
    if (transcriptPath && !(await this.isTranscriptAccessible(pty, pane, transcriptPath))) {
      return null
    }
    const resumeAgent =
      row?.agentType && isTuiAgent(row.agentType) && isResumableTuiAgent(row.agentType)
        ? row.agentType
        : agent
    return { agent: resumeAgent, providerSession }
  }

  /** mcpServers.sessions.stale: how many terminals still use an older list, how many idle ones
   *  Orca can restart in place, and how many are currently busy. */
  async countMcpStaleTerminals(): Promise<{ count: number; restartable: number; busy: number }> {
    const stale = await this.staleMcpTerminals()
    return {
      count: stale.length,
      restartable: stale.filter((entry) => entry.restartable).length,
      busy: stale.filter((entry) => entry.busy).length
    }
  }

  /** mcpServers.sessions.restart: restarts every idle stale terminal whose conversation it can
   *  resume; busy terminals, the rest, and any whose restart was refused, are skipped. */
  async restartMcpStaleTerminals(): Promise<{ restarted: number; skipped: number }> {
    const stale = await this.staleMcpTerminals()
    const queue = stale.filter((entry) => entry.restartable && entry.session)
    let restarted = 0
    const worker = async (): Promise<void> => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { pty, pane, session } = next
        // Last before the stop: earlier restarts take seconds, in which this pane's agent can start
        // working, exit, form an Agent Team, move to another conversation, or the list can change back.
        const result = await this.restartAgentPaneInPlace(
          pty.ptyId,
          session!,
          async () => {
            const current = this.ptysById.get(pty.ptyId)
            const agent = current ? mcpTerminalAgent(current, pane) : null
            if (
              !current?.connected ||
              current.launchEvidence?.kind === 'gone' ||
              this.isAgentTeamsLead(current.ptyId) ||
              this.isMcpTerminalBusy(current) ||
              (await this.mcpTerminalAgentRunning(current, agent)) !== true
            ) {
              return false
            }
            const live = await this.mcpTerminalSession(current, pane, agent)
            // An unreadable list gives no replacement config, so the agent keeps running as it is.
            const { currentTerminalMcpFingerprints } =
              await import('../../../mcp-servers/terminal/terminal-mcp-launch')
            const now = (await currentTerminalMcpFingerprints([pane])).get(pane) ?? null
            return (
              live?.providerSession.id === session!.providerSession.id &&
              now !== null &&
              now !== pane.fingerprint
            )
          },
          // Sync guard after the final await (including liveElsewhere) right before stopAndWait.
          (current) =>
            current.launchEvidence?.kind !== 'gone' &&
            !this.isAgentTeamsLead(current.ptyId) &&
            !this.isMcpTerminalBusy(current)
        )
        if (result.ok) {
          restarted += 1
        } else {
          console.warn('[mcp-servers] a terminal on an older server list did not restart', {
            ptyId: pty.ptyId,
            reason: result.reason
          })
        }
      }
    }
    await Promise.all(Array.from({ length: RESTARTS_AT_ONCE }, worker))
    return { restarted, skipped: stale.length - restarted }
  }
}
