// The runtime layer that types a user's tab name into the tab's agent as its session name, on the
// host that runs the agent.
import { randomUUID } from 'node:crypto'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import { buildAgentTuiClearInputForText } from '../../../shared/agent-launch/startup/agent-tui-input-clear'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeTerminalRename } from '../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { assertTerminalAgentSendable } from '../rpc/terminal/terminal-agent-send-guard'
import {
  isAntigravityProviderComposerEmpty,
  readAgentComposerDraftFromScreen,
  readAntigravityComposerDraftFromLines,
  readAntigravityEmulatorComposerDraft,
  RECOGNIZED_COMPOSER_AGENTS
} from '../terminal/input/agent-composer-draft-reader'
import { terminalIdOf, type WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import {
  AgentSessionRenameSync,
  type AgentSessionRenameReadiness
} from '../terminal/title/agent-session-rename-sync'
import {
  AgentSessionRenameHeld,
  type AgentSessionRenamePane,
  type AgentSessionRenamePasteStage,
  type AgentSessionRenameWriter
} from '../terminal/title/agent-session-rename-writes'
import { isPtyActivelyTyping } from '../terminal/wait/terminal-delivery-hold'
import { createLaunchedAgentWriteGuard } from '../terminal/wait/launched-agent-write-guard'
import { OrcaRuntimeWithAgentQuestions } from './orca-runtime-agent-questions'

// Output racing a read leaves no caught-up screen; a repaint settles within a retry or two.
const COMPOSER_SCREEN_READS = 3

export abstract class OrcaRuntimeWithAgentSessionRename extends OrcaRuntimeWithAgentQuestions {
  /** When each pane's agent last left `done`, i.e. the start of its current or latest turn. */
  private readonly agentTurnStarts = new Map<string, { at: number; open: boolean }>()
  private readonly agentSessionRenames = new AgentSessionRenameSync({
    isEnabled: () => this.store?.getSettings().syncTabNameToAgentSession !== false,
    listTabAgentPanes: (tabId) => this.agentPanesOfTab(tabId),
    readReadiness: (pane) => this.readAgentSessionRenameReadiness(pane),
    readComposer: (pane) => this.readAgentSessionRenameComposer(pane),
    isUserTyping: (pane) => {
      const pty = this.liveAgentPanePty(pane.paneKey)
      return !!pty && isPtyActivelyTyping(this.terminalRunFacts, pty.ptyId)
    },
    readTypedInputMark: (pane) => {
      const pty = this.liveAgentPanePty(pane.paneKey)
      return pty ? this.terminalRunFacts.readTypedInputRevision(pty.ptyId) : -1
    },
    openWriter: (pane) => this.openAgentSessionRenameWriter(pane),
    scheduleRecheck: (recheck, delayMs) => {
      const timer = setTimeout(recheck, delayMs)
      timer.unref?.()
      return () => clearTimeout(timer)
    }
  })

  constructor(...args: ConstructorParameters<typeof OrcaRuntimeWithAgentQuestions>) {
    super(...args)
    // Read rows after the hook server's mutation commits, never inside it.
    this.subscribeAgentStatusRowChanges((paneKey) =>
      queueMicrotask(() => {
        this.noteAgentTurnStart(paneKey)
        this.agentSessionRenames.paneChanged(paneKey)
      })
    )
    this.store?.onSettingsChanged?.((updates) => {
      if ('syncTabNameToAgentSession' in updates) {
        this.agentSessionRenames.settingChanged()
      }
    })
  }

  /** Answers `reply` after a user's tab name main applied gives the tab's sole agent that session
   *  name. Automatic titles (generated, default, resume, reopen) carry no `userRename`. */
  protected followUserTabRename<Reply extends LayoutApplyReply>(
    command: WindowLayoutCommand,
    reply: Reply
  ): Reply {
    if (
      reply.ok &&
      command.type === 'renameTab' &&
      command.kind === 'custom' &&
      command.userRename === true
    ) {
      const hostId = this.getWorkspaceSessionHostIdsForTab(command.workspace, command.tabId)[0]
      const tabId =
        hostId && this.store
          ? terminalIdOf(this.store, hostId, command.workspace, command.tabId)
          : command.tabId
      this.agentSessionRenames.tabRenamed(tabId, command.title)
    }
    return reply
  }

  // A rename main's layout applies reaches followUserTabRename too; the same name twice is one delivery.
  override async renameTerminal(
    handle: string,
    title: string | null,
    options?: { userRename?: true }
  ): Promise<RuntimeTerminalRename> {
    const rename = await super.renameTerminal(handle, title, options)
    if (options?.userRename && rename.tabId) {
      this.agentSessionRenames.tabRenamed(rename.tabId, title)
    }
    return rename
  }

  private noteAgentTurnStart(paneKey: string): void {
    const status = this.liveAgentStatus(paneKey)
    const seen = this.agentTurnStarts.get(paneKey)
    if (!status) {
      this.agentTurnStarts.delete(paneKey)
    } else if (status.state === 'done') {
      if (seen) {
        seen.open = false
      }
    } else if (!seen?.open) {
      this.agentTurnStarts.set(paneKey, { at: status.stateStartedAt, open: true })
    }
  }

  private liveAgentStatus(paneKey: string): AgentStatusIpcPayload | null {
    return (
      this.newestAgentStatusByPane(this.getAgentStatusRowsForPane(paneKey)).get(paneKey) ?? null
    )
  }

  private newestAgentStatusByPane(
    rows: readonly AgentStatusIpcPayload[],
    tabId?: string
  ): Map<string, AgentStatusIpcPayload> {
    const newest = new Map<string, AgentStatusIpcPayload>()
    for (const status of this.paneAgentStatuses(rows)) {
      const seen = newest.get(status.paneKey)
      if (
        !status.structuredHost &&
        (tabId === undefined || (status.tabId ?? parsePaneKey(status.paneKey)?.tabId) === tabId) &&
        (!seen || status.receivedAt > seen.receivedAt)
      ) {
        newest.set(status.paneKey, status)
      }
    }
    return newest
  }

  private agentPanesOfTab(tabId: string): AgentSessionRenamePane[] {
    const statuses = this.newestAgentStatusByPane(this.getAgentProviderSessionRows(tabId), tabId)
    return Array.from(statuses.values(), (status) => ({
      paneKey: status.paneKey,
      agent: status.agentType ?? 'unknown',
      sessionId: status.providerSession?.id ?? null,
      readsComposer: RECOGNIZED_COMPOSER_AGENTS.has(status.agentType ?? '')
    }))
  }

  private liveAgentPanePty(paneKey: string): RuntimePtyWorktreeRecord | null {
    const pty = this.getPtyRecordForPaneKey(paneKey)
    return pty?.connected ? pty : null
  }

  private async readAgentSessionRenameReadiness(
    pane: AgentSessionRenamePane
  ): Promise<AgentSessionRenameReadiness> {
    const status = this.liveAgentStatus(pane.paneKey)
    const pty = this.getPtyRecordForPaneKey(pane.paneKey)
    // A legacy relay pane's status evidence is not this host's to act on.
    if (pty?.connectionId || status?.connectionId) {
      return 'never'
    }
    // Asleep, starting, busy or asking: the rename waits for the same session to be idle again.
    if (!status || status.paneSleep || status.state !== 'done' || !pty?.connected) {
      return 'held'
    }
    const { ptyId } = pty
    const typedAt = this.terminalRunFacts.readLastTypedInputAt(ptyId)
    const refusal = this.deliveryRefusal(ptyId)
    if (
      this.isPtyAwaitingUserInput(ptyId) ||
      // Also holds while the user is typing (evaluatePtyDeliveryHold). An idle screen the rules
      // cannot read (agy with a custom footer) settles instead on the hook's `done` plus the empty
      // composer the first write must prove.
      (refusal !== null &&
        !(refusal !== 'no-terminal' && refusal.kind === 'unsettled' && pane.readsComposer)) ||
      // With no composer reader, typing since the turn began may be a draft Orca cannot see.
      (!pane.readsComposer &&
        typedAt !== null &&
        typedAt >= (this.agentTurnStarts.get(pane.paneKey)?.at ?? status.stateStartedAt))
    ) {
      return 'held'
    }
    try {
      await assertTerminalAgentSendable({
        runtime: this,
        handle: this.issuePtyHandle(pty),
        assertWritable: () => {
          if (!this.ptysById.get(ptyId)?.connected) {
            throw new Error('terminal_not_writable')
          }
        }
      })
    } catch {
      return 'held'
    }
    return (await agentHookServer.agentAcceptsInput(pane.paneKey)) ? 'ready' : 'held'
  }

  private async readAgentSessionRenameComposer(
    pane: AgentSessionRenamePane
  ): Promise<string | null> {
    const ptyId = this.liveAgentPanePty(pane.paneKey)?.ptyId
    if (!ptyId) {
      return null
    }
    const agent = this.getPaneTerminalAgent(ptyId) ?? this.getPtyAgent(ptyId)
    const isAntigravity = agent === 'antigravity' || this.isAntigravityMailGuardTarget(ptyId)
    for (let read = 0; read < COMPOSER_SCREEN_READS; read += 1) {
      // Also catches the whole-screen model up to the latest output.
      const screen = await this.readCurrentTerminalWaitScreen(ptyId)
      if (!screen) {
        continue
      }
      if (this.providerSnapshotPreferredPtys.has(ptyId)) {
        if (isAntigravity) {
          return isAntigravityProviderComposerEmpty(screen)
            ? ''
            : readAntigravityComposerDraftFromLines(screen.lines)
        }
        // A provider frame has no cursor: it shows a draft, never proves an empty composer.
        return readAgentComposerDraftFromScreen(screen, null, agent, false) ?? null
      }
      const composer = this.readCaughtUpRecognizedComposerDraft(ptyId, agent, isAntigravity)
      if (composer) {
        const state = isAntigravity ? this.readWholeScreenModel(ptyId) : null
        return state ? readAntigravityEmulatorComposerDraft(state.emulator) : composer.draft
      }
    }
    return null
  }

  private openAgentSessionRenameWriter(pane: AgentSessionRenamePane): AgentSessionRenameWriter {
    const pty = this.liveAgentPanePty(pane.paneKey)
    if (!pty || !isTuiAgent(pane.agent)) {
      throw new AgentSessionRenameHeld('agent_session_rename_no_terminal')
    }
    // A process handle never wakes a slept pane or starts a restored one, as a pane handle would.
    const handle = this.issuePtyHandle(pty)
    const { ptyId } = pty
    const guard = createLaunchedAgentWriteGuard(this, pane.agent, {
      unprovableHost: 'write-unless-shell'
    })
    const writeRaw = async (text: string): Promise<boolean> => {
      const sent = await this.sendTerminal(
        handle,
        { text },
        {
          inputKind: 'orchestration',
          bypassPluginHooks: true,
          beforeWrite: (id) => guard.beforeWrite(id)
        }
      )
      return sent.accepted
    }
    return {
      paste: async (text, beforeWrite) => {
        let pasteChecked = false
        let submitted = false
        try {
          // Past plugin hooks: no prompt rewrite or typed lead line may change the command.
          await this.sendAgentPromptAfterPluginHooks(handle, text, {
            inputKind: 'orchestration',
            // As a dispatch pointer: the queue is free once Enter lands; the agent's reply is not awaited.
            acceptQueued: true,
            observationTimeoutMs: 0,
            requestId: `agent-session-rename-${randomUUID()}`,
            // Enter waits out a dialog, and never submits input someone typed after the paste.
            withholdSubmitOnDialog: true,
            beforeWrite: async (id) => {
              await guard.beforeWrite(id)
              const stage: AgentSessionRenamePasteStage = !pasteChecked
                ? 'paste'
                : submitted
                  ? 'retry'
                  : 'enter'
              pasteChecked = true
              await beforeWrite(stage)
            },
            onSubmitWritten: () => {
              submitted = true
            }
          })
        } catch (error) {
          // After Enter the agent has the command; only a later retry or observation failed.
          if (!submitted) {
            throw error
          }
        }
        return submitted ? 'submitted' : 'withheld'
      },
      typeKey: writeRaw,
      exclusive: (run) =>
        this.serializeAgentPromptSubmission(
          ptyId,
          this.getPtyLifecycleGeneration(ptyId),
          undefined,
          run
        ),
      clear: async (text) => {
        await writeRaw(buildAgentTuiClearInputForText(text))
      },
      close: () => guard.dispose()
    }
  }
}
