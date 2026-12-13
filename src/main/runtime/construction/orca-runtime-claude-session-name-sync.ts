// The runtime layer that keeps a Claude tab's name and its Claude session name in sync.
import type { ClaudeTerminalEvidence } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-terminal-interrupt'
import { readTerminalComposerTypedText } from '../../../shared/terminal/input/terminal-composer-draft'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { HeadlessEmulator } from '../../daemon/emulation/headless-emulator'
import type { PtyProviderBufferSnapshot } from '../../providers/pty/provider-contract'
import type { AgentStatusStoreView } from '../sidebar-inputs/workspace-facts/workspace-activity-facts-producer'
import { VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS } from '../terminal/output/provider-snapshot-budget'
import { OrcaRuntimeWithAgentQuestions } from './orca-runtime-agent-questions'
import { createRuntimeClaudeSessionNameSync } from './runtime-claude-session-name-sync'

export type ProviderSnapshotComposerDeps = {
  getLifecycleGeneration: () => number
  getOutputSequence: () => number
  serializeBuffer: () => Promise<PtyProviderBufferSnapshot | null>
}

export async function readComposerTypedTextFromProviderSnapshot(
  deps: ProviderSnapshotComposerDeps
): Promise<string | null> {
  const generation = deps.getLifecycleGeneration()
  const snapshot = await deps.serializeBuffer()
  if (
    !snapshot ||
    snapshot.data.length === 0 ||
    // Require proven-closed DEC 2026 state; older daemons omit it and replay never reasserts it.
    snapshot.synchronizedOutput !== false ||
    deps.getLifecycleGeneration() !== generation ||
    deps.getOutputSequence() > snapshot.seq
  ) {
    return null
  }
  const emulator = new HeadlessEmulator({
    cols: snapshot.cols,
    rows: snapshot.rows,
    scrollback: 0
  })
  try {
    await emulator.write(`\x1b[2J\x1b[3J\x1b[H${snapshot.data}`)
    if (
      deps.getLifecycleGeneration() !== generation ||
      deps.getOutputSequence() > snapshot.seq ||
      emulator.isSynchronizedOutput
    ) {
      return null
    }
    return readTerminalComposerTypedText(emulator.getCursorLineContext())
  } finally {
    emulator.dispose()
  }
}

export abstract class OrcaRuntimeWithClaudeSessionNameSync extends OrcaRuntimeWithAgentQuestions {
  private readonly claudeSessionNames = createRuntimeClaudeSessionNameSync(
    this,
    this.store,
    (handle) => this.readClaudeComposerTypedText(handle)
  )

  constructor(...args: ConstructorParameters<typeof OrcaRuntimeWithAgentQuestions>) {
    super(...args)
    this.agentTransitions.subscribe((change) => {
      if (change.kind === 'moved') {
        this.claudeSessionNames.observeTurnChange(change.paneKey)
      }
    })
    let sessionNameSyncEnabled = this.store?.getSettings().claudeSessionNameSync !== false
    this.store?.onSettingsChanged?.((updates) => {
      if (!('claudeSessionNameSync' in updates)) {
        return
      }
      const nextEnabled = this.store?.getSettings().claudeSessionNameSync !== false
      if (nextEnabled !== sessionNameSyncEnabled) {
        sessionNameSyncEnabled = nextEnabled
        this.claudeSessionNames.resetAll()
      }
    })
  }

  /** A tab named in the window: its Claude pane takes the name as its session name. */
  syncClaudeSessionNameForTab(tabId: string, title: string | null): void {
    this.claudeSessionNames.tabRenamed(tabId, title)
  }

  override async renameTerminal(handle: string, title: string | null) {
    // When main owns the layout, renameTerminalInMainLayout runs applyLayoutCommand, which already syncs.
    const main = ORCA_LAYOUT_OWNER_IS_MAIN
      ? await this.renameTerminalInMainLayout(handle, title)
      : null
    if (main) {
      return main
    }
    const rename = await super.renameTerminal(handle, title)
    if (rename.tabId) {
      this.claudeSessionNames.tabRenamed(rename.tabId, rename.title)
    }
    return rename
  }

  override observeClaudeTerminalEvidence(ptyId: string, ev: ClaudeTerminalEvidence): void {
    super.observeClaudeTerminalEvidence(ptyId, ev)
    if (this.ptysById.get(ptyId)?.connectionId) {
      return
    }
    if (ev.kind === 'title') {
      for (const pane of this.collectPaneKeysForPty(ptyId)) {
        this.claudeSessionNames.observeTitle(pane, ev.title)
      }
    } else if (ev.kind === 'reset') {
      for (const pane of this.collectPaneKeysForPty(ptyId)) {
        this.claudeSessionNames.resetPane(pane)
      }
    }
  }

  override attachAgentStatusStore(store: AgentStatusStoreView): () => void {
    const detachParent = super.attachAgentStatusStore(store)
    const detachResets = store.subscribeStatusRowMutations(({ before, after }) => {
      if (before && !after) {
        this.claudeSessionNames.resetPane(before.paneKey)
      }
    })
    return () => {
      detachResets()
      detachParent()
    }
  }

  /** Returns typed composer text (`''` when verified empty), or `null` when unavailable/unverified. */
  protected async readClaudeComposerTypedText(handle: string): Promise<string | null> {
    let ptyId: string | null
    try {
      ptyId = this.getTerminalPtyIdForHandle(handle)
    } catch {
      return null
    }
    if (!ptyId || this.isPtyAwaitingUserInput(ptyId)) {
      return null
    }
    if (this.readWholeScreenModel(ptyId)) {
      const screen = await this.readCurrentTerminalWaitScreen(ptyId)
      if (!screen) {
        return null
      }
      const state = this.readWholeScreenModel(ptyId)
      if (
        !state ||
        state.unrepaintedReflowGrid !== undefined ||
        state.outputSequence !== this.getPtyOutputSequence(ptyId) ||
        state.emulator.isSynchronizedOutput
      ) {
        return null
      }
      return readTerminalComposerTypedText(state.emulator.getCursorLineContext())
    }
    if (this.headlessHydrationState.get(ptyId) === 'pending') {
      return null
    }
    return readComposerTypedTextFromProviderSnapshot({
      getLifecycleGeneration: () => this.getPtyLifecycleGeneration(ptyId),
      getOutputSequence: () => this.getPtyOutputSequence(ptyId),
      serializeBuffer: () =>
        this.serializeProviderTerminalBuffer(
          ptyId,
          { scrollbackRows: 0 },
          { timeoutMs: VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS }
        )
    })
  }
}
