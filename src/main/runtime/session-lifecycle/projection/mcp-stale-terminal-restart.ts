import type { AgentPaneRestarts, RunningAgentPanes } from './running-agent-panes'
import type { McpServerRpcResults } from '#shared/rpc-contract/mcp-servers-rpc-results'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { ClaudeRunningPaneMoves } from './claude-running-pane-account-move'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  isResumableTuiAgent,
  normalizeAgentProviderSession
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { normalizeMcpAgentId } from '../../../../shared/mcp-servers/mcp-servers'
import { isShellProcess } from '../../../../shared/agent-status/process/shell-process-detection'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { terminalMcpPanes } from '../../../mcp-servers/terminal/terminal-mcp-panes'
import type { TerminalMcpPaneLaunch } from '../../../mcp-servers/terminal/terminal-mcp-launch'
import {
  isBusyAgentStatusRow,
  isTranscriptAccessible,
  isUnsavedClaudeProfileFolder,
  mcpTerminalAgent,
  mcpRestartClaudeResumeFolder,
  sessionHolderKey,
  type StaleTerminal
} from './mcp-stale-terminal-pane-state'

// Bound stale-pane transcript checks so large WSL fan-outs never saturate the 64-slot WSL FS gate.
const STALE_CHECKS_AT_ONCE = 2
// Each restart stops one terminal and starts its replacement; a few at a time keeps the host responsive.
const RESTARTS_AT_ONCE = 3

export type McpStaleTerminalsHost = {
  getSettings(): ReturnType<RuntimeStore['getSettings']> | undefined
  readClaudeAccounts(): Promise<ClaudeRateLimitAccountsState | undefined>
  claudeRestartNoteOf(
    pty: RuntimePtyWorktreeRecord
  ): ReturnType<ClaudeRunningPaneMoves['restartNoteOf']>
  wslDistroOf(ptyId: string): string | null | undefined
}

/** This host's own agent terminals still on an older MCP server list than the host's now, and
 *  restarting them in place, their conversation resumed. Chats pick a change up on their next turn. */
export class McpStaleTerminals {
  constructor(
    private readonly panes: RunningAgentPanes,
    private readonly restarts: AgentPaneRestarts,
    private readonly host: McpStaleTerminalsHost
  ) {}

  private async listStale(): Promise<StaleTerminal[]> {
    const live: { pty: RuntimePtyWorktreeRecord; pane: TerminalMcpPaneLaunch }[] = []
    const exited: string[] = []
    for (const [ptyId, pane] of await terminalMcpPanes.all()) {
      const pty = this.panes.ptys.get(ptyId)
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
        if (await this.shellInFront(entry.pty)) {
          continue
        }
        const agent = mcpTerminalAgent(entry.pty, entry.pane)
        const session = agent ? await this.sessionOf(entry.pty, entry.pane, agent) : null
        slots[index] = { ...entry, session, busy: this.isBusy(entry.pty) }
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
    return checked
      .filter(({ pty }) => !this.isSharedClaude(pty))
      .map((entry) => ({
        ...entry,
        restartable:
          !entry.busy &&
          entry.session !== null &&
          !this.panes.isAgentTeamsLead(entry.pty.ptyId) &&
          (holders.get(sessionHolderKey(entry.session))?.size ?? 0) <= 1 &&
          this.restarts.refusalBeforeStop(entry.pty) === null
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
    for (const pty of this.panes.ptys.values()) {
      if (
        !pty.connected ||
        pty.connectionId !== null ||
        isRemoteRuntimePtyId(pty.ptyId) ||
        pty.launchEvidence?.kind === 'gone'
      ) {
        continue
      }
      const recorded = this.panes.paneKeyOf(pty)
      if (!recorded) {
        continue
      }
      for (const row of this.panes.statusRowsOf(recorded)) {
        const session = normalizeAgentProviderSession(row.providerSession)
        const agent = row.agentType ?? pty.launchAgent
        if (session && agent) {
          this.addSessionHolder(holders, `${normalizeMcpAgentId(agent)}\0${session.id}`, pty.ptyId)
        }
      }
      const saved = this.panes.savedSessionOf(pty, recorded)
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

  private isBusy(pty: RuntimePtyWorktreeRecord): boolean | null {
    const recorded = this.panes.paneKeyOf(pty)
    if (!recorded) {
      return null
    }
    const live = this.panes
      .statusRowsOf(recorded)
      .filter((row) => !row.providerSessionOnly && !row.restoredUnconfirmed)
    return live.length ? live.some(isBusyAgentStatusRow) : null
  }

  private isSharedClaude(pty: RuntimePtyWorktreeRecord): boolean {
    const key = this.panes.paneKeyOf(pty)
    return (
      !!key &&
      this.panes
        .statusRowsOf(key)
        .some((r) => r.agentType === 'claude' && r.executionHost === 'shared')
    )
  }

  /**
   * The count's read: the pane's cached foreground name, with no process scan, since it runs for
   * every stale terminal at once. A shell there means its agent exited; anything else is counted.
   * The cached name of a running agent can be its binary's (a version number), so whether the
   * agent itself is in front is read afresh only when a restart is about to stop it.
   */
  private async shellInFront(pty: RuntimePtyWorktreeRecord): Promise<boolean> {
    const name = await this.panes.foregroundName(pty.ptyId)
    return !!name && isShellProcess(name.replace(/^-/, ''))
  }

  /** Whether the pane's foreground process is the agent it launched, read afresh; unchecked when unreadable. */
  private async agentRunning(
    pty: RuntimePtyWorktreeRecord,
    agent: TuiAgent | null
  ): Promise<boolean | 'unchecked'> {
    if (!agent) {
      return 'unchecked'
    }
    const running = await this.panes.readForeground(pty.ptyId, agent)
    // An Agent Teams lead's restart would orphan its teammates: counted, never restarted.
    return typeof running === 'boolean' ? running : 'unchecked'
  }

  private async sessionOf(
    pty: RuntimePtyWorktreeRecord,
    pane: TerminalMcpPaneLaunch,
    agent: TuiAgent | null
  ): Promise<StaleTerminal['session']> {
    const recorded = this.panes.paneKeyOf(pty)
    if (!agent || !isResumableTuiAgent(agent) || !recorded) {
      return null
    }
    const canonicalAgent = normalizeMcpAgentId(agent)
    const row = this.panes
      .statusRowsOf(recorded)
      .find(
        (candidate) =>
          candidate.agentType === agent ||
          (candidate.agentType !== undefined &&
            normalizeMcpAgentId(candidate.agentType) === canonicalAgent)
      )
    const saved = this.panes.savedSessionOf(pty, recorded)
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
    const wslDistro = this.host.wslDistroOf(pty.ptyId)
    if (transcriptPath && !(await isTranscriptAccessible(pty, pane, transcriptPath, wslDistro))) {
      return null
    }
    const resumeAgent =
      row?.agentType && isTuiAgent(row.agentType) && isResumableTuiAgent(row.agentType)
        ? row.agentType
        : agent
    if (
      resumeAgent === 'claude' &&
      !(pty.isWsl || pane.wsl || wslDistro || pty.wslDistro || pane.wslDistro) &&
      isUnsavedClaudeProfileFolder(
        providerSession,
        this.host.claudeRestartNoteOf(pty),
        this.host.getSettings()?.claudeManagedAccounts ?? []
      )
    ) {
      return null
    }
    return { agent: resumeAgent, providerSession }
  }

  async count(): Promise<Required<McpServerRpcResults['mcpServers.sessions.stale']>> {
    const stale = await this.listStale()
    return {
      count: stale.length,
      restartable: stale.filter((entry) => entry.restartable).length,
      busy: stale.filter((entry) => entry.busy).length,
      panes: stale.flatMap(({ pty, pane, busy }) => {
        const address = parsePaneKey(this.panes.paneKeyOf(pty) ?? '')
        if (!address) {
          return []
        }
        return [
          {
            worktreeId: pty.worktreeId,
            tabId: address.tabId,
            leafId: address.leafId,
            agent: mcpTerminalAgent(pty, pane),
            busy
          }
        ]
      })
    }
  }

  /** mcpServers.sessions.restart: restarts every idle stale terminal whose conversation it can
   *  resume; busy terminals, the rest, and any whose restart was refused, are skipped. */
  async restartIdle(): Promise<{ restarted: number; skipped: number }> {
    const stale = await this.listStale()
    const queue = stale.filter((entry) => entry.restartable && entry.session)
    const claudeSession = ({ session }: StaleTerminal) =>
      session?.agent === 'claude' ? session.providerSession : undefined
    // With no saved account every launch is System default. Windows resumes carry no folder prefix:
    // PowerShell and cmd have no per-command assignment, and WSL panes take their distro's account.
    const claudeFolders =
      process.platform !== 'win32' &&
      queue.some(claudeSession) &&
      this.host.getSettings()?.claudeManagedAccounts?.length
        ? await this.host.readClaudeAccounts().catch((error: unknown) => {
            // Each pane then resumes on the selected account.
            console.warn('[mcp-servers] could not read Claude accounts for a restart', error)
            return undefined
          })
        : undefined
    let restarted = 0
    const worker = async (): Promise<void> => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { pty, pane, session } = next
        const claudeProviderSession = claudeSession(next)
        const settings = this.host.getSettings()
        const claudeResumeFolder =
          claudeProviderSession && claudeFolders && settings
            ? mcpRestartClaudeResumeFolder(
                claudeProviderSession,
                this.host.claudeRestartNoteOf(pty),
                claudeFolders,
                settings
              )
            : undefined
        // Last before the stop: earlier restarts take seconds, in which this pane's agent can start
        // working, exit, form an Agent Team, move to another conversation, or the list can change back.
        const result = await this.restarts.restart(
          pty.ptyId,
          { ...session!, ...(claudeResumeFolder && { claudeResumeFolder }) },
          async () => {
            const current = this.panes.ptys.get(pty.ptyId)
            const agent = current ? mcpTerminalAgent(current, pane) : null
            if (
              !current?.connected ||
              current.launchEvidence?.kind === 'gone' ||
              this.panes.isAgentTeamsLead(current.ptyId) ||
              this.isBusy(current) ||
              (await this.agentRunning(current, agent)) !== true
            ) {
              return false
            }
            const live = await this.sessionOf(current, pane, agent)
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
            !this.panes.isAgentTeamsLead(current.ptyId) &&
            !this.isBusy(current)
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
