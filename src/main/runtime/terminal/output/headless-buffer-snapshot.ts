import { PendingHeadlessTerminal, type HeadlessTerminalModel } from './headless-emulator-gate'
import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import { OrcaRuntimeWithRestoredAgentDialogScreen } from './restored-agent-dialog-screen'
import type { TerminalColorState } from '../../../../shared/terminal/protocol/queries/terminal-view-attributes'
import { parseTerminalKittyKeyboardFlags } from '../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import type {
  OrchestrationCompatibilitySshAttachmentAuthority,
  OrchestrationCompatibilitySshTerminal
} from '../../orchestration/terminal-authority/orchestration-compatibility-authority'
import { resolveRemotePaneTerminalHandle } from '../surface/remote-layout-subscription-pool'
import { randomUUID } from 'node:crypto'
import type {
  RuntimeHeadlessTerminal,
  RuntimeTerminalBufferOptions,
  RuntimeTerminalBufferSnapshot
} from '../records/runtime-terminal-state-records'

export abstract class OrcaRuntimeWithSerializeHeadlessTerminalBuffer extends OrcaRuntimeWithRestoredAgentDialogScreen {
  /** Keyed by the attachment that carries each one, so releasing it forgets the terminal. */
  protected readonly orchestrationCompatibilitySshTerminals = new Map<
    string,
    OrchestrationCompatibilitySshTerminal
  >()
  private readonly headlessExitHolds = new Map<
    string,
    { generation: number; count: number; exited: HeadlessTerminalModel | null }
  >()

  /** Bind every budget retry to the PTY that owned the stream before mobile fit. */
  bindTerminalPublication(ptyId: string) {
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const hold = this.headlessExitHolds.get(ptyId)
    const isCurrent = () => this.ptyLifecycleGenerationById.get(ptyId) === generation
    return {
      isCurrent,
      serializeTerminalBuffer: async (_id: string, opts?: RuntimeTerminalBufferOptions) => {
        const frame = isCurrent() ? await this.serializeTerminalBuffer(ptyId, opts) : null
        if (isCurrent() || hold?.generation !== generation) {
          return frame
        }
        return this.serializeHeadlessTerminalBuffer(ptyId, opts, () => hold.exited ?? undefined)
      }
    }
  }

  protected async serializeHeadlessTerminalBuffer(
    ptyId: string,
    opts: { scrollbackRows?: number; includeEmpty?: boolean } = {},
    readModel = () => this.readableHeadlessTerminal(ptyId)
  ): Promise<(RuntimeTerminalBufferSnapshot & { source: 'headless' }) | null> {
    const model = readModel()
    const state = model instanceof PendingHeadlessTerminal ? await model.ready.promise : model
    if (!state) {
      return null
    }
    await state.writeChain
    await state.ownership.settle()
    // Capture image and applied progress in the same ordered operation as parsing.
    const completion = state.writeChain.then(() => {
      if (readModel() !== state) {
        return null
      }
      // Why: normal history is separated from an active alternate frame, so the
      // caller's scrollback policy can be honored without painting it into alt.
      const scrollbackRows = opts.scrollbackRows ?? 0
      const snapshot = state.emulator.getSnapshot({ scrollbackRows })
      const terminalOwner = state.ownership.owner
      const pendingEscapeTailAnsi = state.seedCoverage
        ? state.seedCoverage.escapeTail
        : snapshot.pendingEscapeTailAnsi
      const data = snapshot.rehydrateSequences + snapshot.snapshotAnsi
      if (!data && !opts.includeEmpty) {
        return null
      }
      const frame = {
        data,
        frameRestoreAnsi: snapshot.frameRestoreAnsi,
        cols: snapshot.cols,
        rows: snapshot.rows,
        cwd: snapshot.cwd,
        lastTitle: snapshot.lastTitle,
        seq: state.outputSequence,
        source: 'headless' as const,
        oscLinks: snapshot.oscLinks,
        scrollbackAnsi: snapshot.scrollbackAnsi,
        // Capture flags at the image's stream position to prevent duplicate/out-of-order replay pushes and pops.
        ...(parseTerminalKittyKeyboardFlags(snapshot.modes?.kittyKeyboardFlags) !== undefined
          ? { kittyKeyboardFlags: snapshot.modes.kittyKeyboardFlags }
          : {}),
        ...(terminalOwner ? { terminalOwner } : {}),
        // Alt snapshots must preserve xterm history used for TUI scroll-up after tab return.
        alternateScreen: snapshot.modes?.alternateScreen ?? state.emulator.isAlternateScreen,
        // Do not fold into data: the restorer's later reset would abort this partial escape.
        pendingEscapeTailAnsi
      }
      return this.headlessTerminals.get(ptyId) === state
        ? this.preferTrackedLastTitle(ptyId, {
            ...frame,
            cwd: frame.cwd ?? this.terminalCwdByPtyId.get(ptyId)
          })
        : frame
    })
    state.writeChain = completion.then(
      () => {},
      () => {}
    )
    return completion
  }

  /** OSC color state of this PTY's model, which alone sees this host's theme pushes; undefined when unknown. */
  readHeadlessTerminalColorState(
    ptyId: string,
    parsedThroughSeq: number
  ): TerminalColorState | undefined {
    const state = this.readableHeadlessTerminal(ptyId)
    // Why not await writeChain: a reveal must not wait for main to parse a flood backlog.
    // A lagging model may hold older colors than the pane painted before hiding; unknown keeps the pane's.
    return state &&
      !(state instanceof PendingHeadlessTerminal) &&
      state.outputSequence >= parsedThroughSeq
      ? state.emulator.colorState
      : undefined
  }

  // An exited PTY's held model answers only while no live PTY has taken its id.
  protected readableHeadlessTerminal(ptyId: string): HeadlessTerminalModel | undefined {
    return (
      this.headlessEmulatorGate.get(ptyId) ??
      (this.ptysById.get(ptyId)?.connected === true
        ? undefined
        : (this.headlessExitHolds.get(ptyId)?.exited ?? undefined))
    )
  }

  /** Keeps the PTY's model readable through its exit until released, so a stream mid-publication can still serialize it. */
  holdHeadlessTerminalThroughExit(ptyId: string): () => void {
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const existing = this.headlessExitHolds.get(ptyId)
    const hold =
      existing?.generation === generation ? existing : { generation, count: 0, exited: null }
    this.headlessExitHolds.set(ptyId, hold)
    hold.count += 1
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      hold.count -= 1
      if (hold.count > 0) {
        return
      }
      if (this.headlessExitHolds.get(ptyId) === hold) {
        this.headlessExitHolds.delete(ptyId)
      }
      if (hold.exited) {
        this.disposeHeldModel(hold.exited)
      }
    }
  }

  private disposeHeldModel(model: HeadlessTerminalModel): void {
    if (model instanceof PendingHeadlessTerminal) {
      this.headlessEmulatorGate.cancel(model)
    } else {
      disposeHeadlessEmulator(model)
    }
  }

  protected disposeHeadlessTerminalOnExit(ptyId: string, generation: number): void {
    const hold = this.headlessExitHolds.get(ptyId)
    const model = this.headlessEmulatorGate.get(ptyId)
    if (hold?.generation !== generation || !model) {
      this.disposeHeadlessTerminal(ptyId)
      return
    }
    this.headlessHydrationState.delete(ptyId)
    hold.exited = model
    // A held image belongs only to this publication. Never reinsert it under a reused PTY id.
    if (model instanceof PendingHeadlessTerminal) {
      this.headlessEmulatorGate.hold(model, (state) => {
        hold.exited = state
        if (state) {
          silenceHeadlessEmulator(state)
        }
      })
    } else {
      this.headlessTerminals.delete(ptyId)
      silenceHeadlessEmulator(model)
    }
  }

  protected disposeHeadlessTerminal(ptyId: string): void {
    this.headlessEmulatorGate.dispose(ptyId)
    this.headlessHydrationState.delete(ptyId)
    const state = this.headlessTerminals.get(ptyId)
    if (state) {
      this.headlessTerminals.delete(ptyId)
      silenceHeadlessEmulator(state)
      disposeHeadlessEmulator(state)
    }
  }

  resolveLeafForHandle(handle: string): { ptyId: string | null } | null {
    const record = this.handles.get(handle)
    if (!record) {
      return null
    }
    if (record.tabId.startsWith('pty:')) {
      return { ptyId: record.ptyId }
    }
    const leaf = this.leaves.get(this.getLeafKey(record.tabId, record.leafId))
    if (!leaf) {
      return null
    }
    return { ptyId: leaf.ptyId }
  }

  // Concrete-PTY handles cannot adopt later pane occupants; only pre-spawn handles may bind their first PTY (#7718).
  resolveLiveLeafForHandle(
    handle: string,
    context?: TerminalIdentityReadContext
  ): { ptyId: string | null } | null {
    // Repair runtime-owned handles cleared by renderer reload before reading their records.
    this.getLivePtyForHandle(handle, context)
    const record = this.handles.get(handle)
    if (!record) {
      return null
    }
    if (record.tabId.startsWith('pty:')) {
      return { ptyId: record.ptyId }
    }
    const leaf = this.leaves.get(this.getLeafKey(record.tabId, record.leafId))
    if (!leaf) {
      return null
    }
    if (
      record.ptyId !== null &&
      (leaf.ptyId !== record.ptyId || leaf.ptyGeneration !== record.ptyGeneration) &&
      !this.isSleptLeafBinding(handle, leaf)
    ) {
      throw new Error('terminal_handle_stale')
    }
    return { ptyId: leaf.ptyId }
  }

  protected resolveRemotePaneTerminalHandle(ptyId: string) {
    return resolveRemotePaneTerminalHandle(
      {
        pty: this.ptysById.get(ptyId),
        verdictStatus: this.getPtyLivenessVerdict(ptyId)?.status,
        issueHandle: (pty) => this.issuePtyHandle(pty),
        resolveLiveLeafPtyId: (handle) => this.resolveLiveLeafForHandle(handle)?.ptyId
      },
      ptyId
    )
  }

  getOrchestrationCompatibilityHostId(): 'local' {
    return 'local'
  }

  registerOrchestrationCompatibilitySshAttachment(
    targetId: string,
    connectionIncarnation: string,
    terminal?: OrchestrationCompatibilitySshTerminal
  ): OrchestrationCompatibilitySshAttachmentAuthority {
    const authority = Object.freeze({
      kind: 'ssh' as const,
      targetId,
      connectionIncarnation,
      attachmentId: randomUUID()
    })
    this.orchestrationCompatibilitySshAttachments.set(authority.attachmentId, authority)
    if (terminal) {
      this.orchestrationCompatibilitySshTerminals.set(
        authority.attachmentId,
        Object.freeze({ ...terminal })
      )
    }
    if (terminal) {
      this.crewChanges.notify()
    }
    return authority
  }

  releaseOrchestrationCompatibilitySshAttachment(attachmentId: string): void {
    this.orchestrationCompatibilitySshAttachments.delete(attachmentId)
    if (this.orchestrationCompatibilitySshTerminals.delete(attachmentId)) {
      this.crewChanges.notify()
    }
  }

  /**
   * Only while an attachment holds it, and only for a handle this runtime does not host. Two hosts
   * claiming one handle name nobody: neither may borrow the other's pane or process.
   */
  protected getOrchestrationCompatibilitySshTerminal(
    handle: string,
    context?: TerminalIdentityReadContext
  ): OrchestrationCompatibilitySshTerminal | undefined {
    let found: { targetId: string; terminal: OrchestrationCompatibilitySshTerminal } | undefined
    const candidates = context
      ? context.sshAttachmentIds(handle)
      : this.orchestrationCompatibilitySshTerminals.keys()
    for (const attachmentId of candidates) {
      const terminal = this.orchestrationCompatibilitySshTerminals.get(attachmentId)
      if (!terminal) {
        continue
      }
      const targetId = this.orchestrationCompatibilitySshAttachments.get(attachmentId)?.targetId
      if (terminal.handle !== handle || !targetId) {
        continue
      }
      if (
        found &&
        (found.targetId !== targetId ||
          found.terminal.paneKey !== terminal.paneKey ||
          found.terminal.processIncarnation !== terminal.processIncarnation)
      ) {
        return undefined
      }
      found = { targetId, terminal }
    }
    return found?.terminal
  }
}

function silenceHeadlessEmulator(state: RuntimeHeadlessTerminal): void {
  state.emulator.disableQueryReplyForwarding()
  state.ownership.dispose()
}

function disposeHeadlessEmulator(state: RuntimeHeadlessTerminal): void {
  state.writeChain.finally(() => state.emulator.dispose()).catch(() => state.emulator.dispose())
}
