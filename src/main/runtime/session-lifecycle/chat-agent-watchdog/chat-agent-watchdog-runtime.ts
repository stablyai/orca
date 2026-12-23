import { access } from 'node:fs/promises'
import { HOST_RESTART_REFUSALS } from '../projection/pane-agent-restart-for-client'
import { OrcaRuntimeWithWindowOwnership } from '../../window-ownership/orca-runtime-window-ownership'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { isResumableTuiAgent } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { heldLaunchConfig } from '../../terminal/launch/launch-evidence'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { ChatAgentWatchdogState } from '../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'
import type { RuntimeTerminalAgentStatus } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { ChatAgentWatchdog } from './chat-agent-watchdog'
import type {
  ChatAgentRestartGuard,
  ChatAgentRestartOutcome,
  ChatAgentWatchdogPane,
  ChatAgentWatchdogRecord
} from './chat-agent-watchdog-types'
import { readKernelOomKillSince } from './chat-agent-oom-probe'
import { isLocalPtyCensusComplete } from '../../../memory/local-pty-census'
import { ChatAgentHistoryKeeper } from './chat-agent-history-keeper'
import { chatTabPaneKey } from './chat-tab-pane-key'
import type { PaneAgentRestartResult } from '../../../../shared/native-chat/agent-presence/pane-agent-restart-contract'
import { requestWindowChatAgentRestart } from './chat-agent-window-restart'
import {
  chatAgentWatchdogRecordsSaved,
  loadChatAgentWatchdogRecords,
  saveChatAgentWatchdogRecords
} from './chat-agent-watchdog-store'

const HEARTBEAT_MS = 10_000

/** Every chat pane's agent is watched on the host itself, so a headless server notices and resumes a
 *  killed agent with no window or phone attached. */
export abstract class OrcaRuntimeWithChatAgentWatchdog extends OrcaRuntimeWithWindowOwnership {
  private chatAgentWatchdogInstance: ChatAgentWatchdog | null = null
  private chatAgentHistory: ChatAgentHistoryKeeper | null = null
  private chatAgentHeartbeat: ReturnType<typeof setTimeout> | null = null
  /** Settles once the last run's records are loaded, so no read or send answers before them. */
  private chatAgentWatchdogLoaded: Promise<void> = Promise.resolve()
  private readonly chatAgentHydratedWorktrees = new Set<string>()

  override registerPty(...args: Parameters<OrcaRuntimeWithWindowOwnership['registerPty']>) {
    const registered = super.registerPty(...args)
    this.kickChatAgentHeartbeat()
    return registered
  }

  /** Boot restores PTYs without registerPty, so a headless host watches its restored chats before any client asks,
   *  complete census or not: the watchdog keeps an unlisted restored chat's record until a complete one. */
  startChatAgentWatchdogAtBoot(): void {
    this.kickChatAgentHeartbeat()
  }

  protected override onShellCommandFinished(ptyId: string, exitCode: number | null): void {
    super.onShellCommandFinished(ptyId, exitCode)
    this.chatAgentWatchdogInstance?.noteCommandFinished(ptyId, exitCode)
  }

  override async getTerminalAgentStatus(
    ...args: Parameters<OrcaRuntimeWithWindowOwnership['getTerminalAgentStatus']>
  ): Promise<RuntimeTerminalAgentStatus> {
    const status = await super.getTerminalAgentStatus(...args)
    const chatAgent = await this.chatAgentStateForHandle(args[0])
    return chatAgent ? { ...status, chatAgent } : status
  }

  /** A window's own chat pane, which it names by pane key rather than by terminal handle. The launch recipe comes
   *  without its env, which never leaves the host: a Resume keeps the model and flags after Orca restarted. */
  async chatAgentStateForPaneKey(paneKey: string): Promise<ChatAgentWatchdogState | null> {
    await this.chatAgentRecordsReady()
    const record = this.chatAgentWatchdogInstance?.recordOf(paneKey)
    if (!record) {
      return null
    }
    const state = (await this.chatAgentHistory?.describe(paneKey, record.state)) ?? record.state
    return record.launchConfig
      ? { ...state, launchConfig: { ...record.launchConfig, agentEnv: {} } }
      : state
  }

  async chatAgentStateForHandle(handle: string): Promise<ChatAgentWatchdogState | null> {
    await this.chatAgentRecordsReady()
    const paneKey = this.chatAgentPaneKeyForHandle(handle)
    const state = paneKey ? this.chatAgentWatchdogInstance?.recordOf(paneKey)?.state : null
    return state && paneKey
      ? ((await this.chatAgentHistory?.describe(paneKey, state)) ?? state)
      : null
  }

  /** Orca's saved history of a chat, for a restart that carries it into a new session. */
  async chatAgentSavedHistory(target: {
    paneKey?: string
    terminal?: string
  }): Promise<string | null> {
    await this.chatAgentRecordsReady()
    const paneKey = target.terminal
      ? this.chatAgentPaneKeyForHandle(target.terminal)
      : target.paneKey
    const state = paneKey ? this.chatAgentWatchdogInstance?.recordOf(paneKey)?.state : null
    return paneKey && state
      ? ((await this.chatAgentHistory?.savedText(paneKey, state)) ?? null)
      : null
  }

  /** What a Resume of this chat's agent names when the caller knows no session: the saved one and its recipe. */
  chatAgentResumeRecord(handle: string): ChatAgentWatchdogRecord | null {
    const paneKey = this.chatAgentPaneKeyForHandle(handle)
    return (paneKey ? this.chatAgentWatchdogInstance?.recordOf(paneKey) : null) ?? null
  }

  /** Every chat lookup waits for the last run's records, so none answers before they are restored. */
  private async chatAgentRecordsReady(): Promise<void> {
    this.kickChatAgentHeartbeat()
    await this.chatAgentWatchdogLoaded
  }

  private chatAgentPaneKeyForHandle(handle: string): string | null {
    const ptyId = this.resolveLiveLeafForHandle(handle)?.ptyId
    return (ptyId ? this.chatAgentPaneForPty(ptyId)?.paneKey : null) ?? null
  }

  /** A chat send must not reach a shell: refused when this pane's agent is known gone, or just found gone. */
  async chatSendRefusal(
    handle: string,
    chatInput: true | undefined
  ): Promise<'agent-exited' | undefined> {
    if (chatInput !== true) {
      return undefined
    }
    const watchdog = this.startChatAgentWatchdog()
    await this.chatAgentRecordsReady()
    const ptyId = this.resolveLiveLeafForHandle(handle)?.ptyId
    const pane = ptyId ? this.chatAgentPaneForPty(ptyId) : null
    return pane && watchdog && (await watchdog.confirmGone(pane)) ? 'agent-exited' : undefined
  }

  /** The user chose an action on the exit notice: no automatic resume may race it, including one the last run's
   *  records would schedule once loaded. */
  async cancelChatAgentAutoRestart(target: { terminal?: string; paneKey?: string }): Promise<void> {
    const watchdog = this.startChatAgentWatchdog()
    await this.chatAgentWatchdogLoaded
    const paneKey = target.terminal
      ? this.chatAgentPaneKeyForHandle(target.terminal)
      : target.paneKey
    watchdog?.cancelRestart(paneKey)
    // Answered once on disk, so a host restart right after cannot reschedule a resume the user stopped.
    await chatAgentWatchdogRecordsSaved()
  }

  private startChatAgentWatchdog(): ChatAgentWatchdog | null {
    if (this.chatAgentWatchdogInstance) {
      return this.chatAgentWatchdogInstance
    }
    let userDataPath: string
    try {
      userDataPath = getAppEnvironment().getPath('userData')
    } catch {
      // No app environment (unit tests): nothing to watch or persist.
      return null
    }
    const history = new ChatAgentHistoryKeeper(userDataPath)
    // A file that could not be read keeps its records: this run's partial map must not replace them.
    let recordsLoaded = false
    this.chatAgentHistory = history
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => this.listChatAgentPanes(),
      censusComplete: isLocalPtyCensusComplete,
      readForeground: (ptyId, agent) => this.readLaunchedAgentForeground(ptyId, agent),
      readOomKill: readKernelOomKillSince,
      restart: (pane, record, guard) => this.restartChatAgentPane(pane, record, guard),
      autoRestartEnabled: () => this.store?.getSettings?.()?.nativeChatAgentAutoRestart !== false,
      save: (records) => {
        if (recordsLoaded) {
          saveChatAgentWatchdogRecords(userDataPath, records)
        }
        history.retain(records.keys())
      },
      publish: (paneKey, state) => history.noteState(paneKey, state),
      now: () => Date.now(),
      schedule: (run, delayMs) => {
        const timer = setTimeout(run, delayMs)
        timer.unref?.()
        return () => clearTimeout(timer)
      }
    })
    this.chatAgentWatchdogInstance = watchdog
    this.chatAgentWatchdogLoaded = loadChatAgentWatchdogRecords(userDataPath).then((saved) => {
      if (saved) {
        recordsLoaded = true
        watchdog.restore(saved)
        history.markRecordsRestored()
      }
      this.kickChatAgentHeartbeat()
    })
    return watchdog
  }

  /** The heartbeat runs while any chat pane or record exists and stops when there is none; a pane registration or a
   *  chat's read or send starts it again. */
  private kickChatAgentHeartbeat(): void {
    const watchdog = this.startChatAgentWatchdog()
    if (!watchdog || this.chatAgentHeartbeat) {
      return
    }
    const beat = (): void => {
      void watchdog.tick().then(() => {
        this.chatAgentHeartbeat = null
        if (!watchdog.isIdle()) {
          this.kickChatAgentHeartbeat()
        }
      })
    }
    this.chatAgentHeartbeat = setTimeout(beat, HEARTBEAT_MS)
    this.chatAgentHeartbeat.unref?.()
  }

  private chatAgentPaneForPty(ptyId: string): ChatAgentWatchdogPane | null {
    return this.listChatAgentPanes().find((pane) => pane.ptyId === ptyId) ?? null
  }

  /** Local panes shown as chats whose agent is known: SSH and paired-server panes are their own host's. */
  private listChatAgentPanes(): ChatAgentWatchdogPane[] {
    const panes: ChatAgentWatchdogPane[] = []
    this.hydrateChatAgentWorktrees()
    for (const { tabs } of this.mobileSessionTabsByWorktree.values()) {
      for (const tab of tabs) {
        if (tab.type !== 'terminal' || tab.viewMode !== 'chat' || !tab.ptyId) {
          continue
        }
        const pty = this.ptysById.get(tab.ptyId)
        if (!pty?.connected || pty.connectionId !== null || isRemoteRuntimePtyId(tab.ptyId)) {
          continue
        }
        // Keyed by the chat tab's own tab and leaf: stable across restarts, where a reattached terminal's pane
        // binding is missing or differs until a client binds it.
        const paneKey = chatTabPaneKey(tab.parentTabId, tab.leafId) ?? this.paneOfPty(pty).paneKey
        if (!paneKey) {
          continue
        }
        const rows = this.getAgentStatusRowsForPane(paneKey)
        const evidence = pty.launchEvidence
        // After an Orca restart an exited agent left no launch or status: its saved record still names it.
        const agent =
          tab.launchAgent ??
          (evidence?.kind === 'held' ? evidence.agent : undefined) ??
          rows.map((row) => row.agentType).find(isTuiAgent) ??
          this.chatAgentWatchdogInstance?.recordOf(paneKey)?.state.agent
        if (!agent || !isTuiAgent(agent)) {
          continue
        }
        const row = rows.find((candidate) => candidate.agentType === agent)
        const launchConfig = heldLaunchConfig(pty, agent)
        panes.push({
          paneKey,
          ptyId: tab.ptyId,
          agent,
          sessionId: row?.providerSession?.id ?? null,
          ...(row?.providerSession?.transcriptPath
            ? { transcriptPath: row.providerSession.transcriptPath }
            : {}),
          ...(launchConfig ? { launchConfig } : {})
        })
      }
    }
    return panes
  }

  /** A headless host fills its tab list only when a client asks for it; after an Orca restart with nothing
   *  attached, the watchdog asks for every workspace that has a live terminal here, as a client's list would. */
  private hydrateChatAgentWorktrees(): void {
    for (const pty of this.ptysById.values()) {
      const { worktreeId } = pty
      if (
        pty.connected &&
        pty.connectionId === null &&
        !this.mobileSessionTabsByWorktree.has(worktreeId) &&
        !this.chatAgentHydratedWorktrees.has(worktreeId)
      ) {
        // Once per workspace: one with no tabs to restore would otherwise be read again every heartbeat.
        this.chatAgentHydratedWorktrees.add(worktreeId)
        this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
          allowAttachedWindow: true,
          onlyRuntimeOwnedTerminals: true
        })
        this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
      }
    }
  }

  private async restartChatAgentInWindow(
    pane: ChatAgentWatchdogPane,
    record: ChatAgentWatchdogRecord
  ): Promise<PaneAgentRestartResult | null> {
    let windowId: number
    try {
      windowId = this.getAuthoritativeWindowId()
    } catch {
      // A serve host has no window: the host restarts the pane itself.
      return null
    }
    return requestWindowChatAgentRestart(windowId, pane, record)
  }

  private async restartChatAgentPane(
    pane: ChatAgentWatchdogPane,
    record: ChatAgentWatchdogRecord,
    guard: ChatAgentRestartGuard
  ): Promise<ChatAgentRestartOutcome> {
    const pty = this.ptysById.get(pane.ptyId)
    if (!pty || !isResumableTuiAgent(pane.agent)) {
      return { ok: false, reason: 'no_resume' }
    }
    // A window that shows the pane restarts it there, as its Resume button does; the host restarts the rest.
    const viaWindow = await this.restartChatAgentInWindow(pane, record)
    if (viaWindow) {
      return viaWindow.ok ? { ok: true } : { ok: false, reason: viaWindow.reason }
    }
    const providerSession = this.paneAgentRestartSession(pty, pane.agent, {
      sessionId: record.state.sessionId,
      transcriptPath: record.state.transcriptPath ?? null
    })
    if (!providerSession) {
      return { ok: false, reason: 'no_resume' }
    }
    // A missing history file is a session the agent cannot resume: the user picks a restart with history.
    const { transcriptPath } = providerSession
    if (
      transcriptPath &&
      !(await access(transcriptPath).then(
        () => true,
        () => false
      ))
    ) {
      return { ok: false, reason: 'no_resume' }
    }
    // A user stop or restart, or an agent started by hand, ends the attempt up to the terminal's stop.
    const result = await this.restartAgentPaneInPlace(
      pane.ptyId,
      {
        agent: pane.agent,
        providerSession,
        keepLaunchModel: true,
        ...(record.launchConfig ? { launchConfig: record.launchConfig } : {})
      },
      guard.stillCurrent,
      guard.isCurrent
    )
    return result.ok ? { ok: true } : { ok: false, reason: HOST_RESTART_REFUSALS[result.reason] }
  }
}
