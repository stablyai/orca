import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import { OrcaRuntimeWithRestoredAgentDialogScreen } from './restored-agent-dialog-screen'
import type { TerminalOscLinkRange } from '../../../../shared/terminal/links/terminal-osc-link-ranges'
import type { TerminalColorState } from '../../../../shared/terminal/protocol/queries/terminal-view-attributes'
import { parseTerminalKittyKeyboardFlags } from '../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import { OrchestrationCallerVerifier } from '../../orchestration/terminal-authority/verify-orchestration-compatibility-caller'
import type { OrchestrationCompatibilityEvidence } from '../../../../shared/orchestration/orchestration-compatibility-evidence'
import type {
  OrchestrationCompatibilityCallerAuthority,
  OrchestrationCompatibilitySshAttachmentAuthority,
  OrchestrationCompatibilitySshTerminal,
  OrchestrationCompatibilityTerminalAuthority
} from '../../orchestration/terminal-authority/orchestration-compatibility-authority'
import { resolveRemotePaneTerminalHandle } from '../surface/remote-layout-subscription-pool'
import { randomUUID } from 'node:crypto'
import { RuntimeKittyFileReader } from '../../files/paths/runtime-kitty-file-reader'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import { disposeHeadlessEmulator, type HeadlessExitHold } from './pruned-remote-screens'

export type HeadlessTerminalBuffer = {
  data: string
  cols: number
  rows: number
  cwd?: string | null
  lastTitle?: string
  seq?: number
  source?: 'headless'
  oscLinks?: TerminalOscLinkRange[]
  alternateScreen?: boolean
  scrollbackAnsi?: string
  kittyKeyboardFlags?: number
  terminalOwner?: 'shell'
  // Restore dangling escapes last, after resets, so the next live chunk completes them (#7329).
  pendingEscapeTailAnsi?: string
}

export abstract class OrcaRuntimeWithSerializeHeadlessTerminalBuffer extends OrcaRuntimeWithRestoredAgentDialogScreen {
  readonly kittyFiles = new RuntimeKittyFileReader({
    resolveLiveLeafForHandle: (handle) => this.resolveLiveLeafForHandle(handle),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getWslDistro: (ptyId) => this.wslDistroByPtyId.get(ptyId),
    resolveWorkspaceSelector: (selector) => this.resolveWorkspaceSelector(selector),
    fileRead: (ptyId, request, result) =>
      this.headlessTerminals.get(ptyId)?.placeholderImages.fileRead(request, result)
  })

  /** Keyed by the attachment that carries each one, so releasing it forgets the terminal. */
  protected readonly orchestrationCompatibilitySshTerminals = new Map<
    string,
    OrchestrationCompatibilitySshTerminal
  >()

  protected readonly orchestrationCallerVerifier = new OrchestrationCallerVerifier({
    getDispatchAuthority: (handle) => this.getOrchestrationDispatchAuthority(handle),
    attestHookAuthority: (claim) => this.attestAgentHookCompatibilityAuthorityFn?.(claim) ?? null,
    paneOf: (pty) => this.paneOfPty(pty),
    restoredAuthorityByPtyId: this.restoredOrchestrationAuthorityByPtyId,
    sshTerminals: this.orchestrationCompatibilitySshTerminals,
    sshAttachments: this.orchestrationCompatibilitySshAttachments
  })

  abstract getOrchestrationDispatchAuthority(
    handle: string
  ): OrchestrationCompatibilityTerminalAuthority | null

  verifyOrchestrationCompatibilityCaller(
    evidence: OrchestrationCompatibilityEvidence | null | undefined,
    options?: { currentRuntimeLaunchSufficient?: boolean }
  ): OrchestrationCompatibilityCallerAuthority | null {
    return this.orchestrationCallerVerifier.verify(evidence, options)
  }

  protected readonly headlessExitHolds = new Map<string, HeadlessExitHold>()

  protected async serializeHeadlessTerminalBuffer(
    ptyId: string,
    opts: { scrollbackRows?: number; includeEmpty?: boolean } = {}
  ): Promise<HeadlessTerminalBuffer | null> {
    const state = this.readableHeadlessTerminal(ptyId)
    if (!state) {
      return null
    }
    await state.writeChain
    await state.ownership.settle()
    // Capture image and applied progress in the same ordered operation as parsing.
    const completion = state.writeChain.then(() => {
      if (this.readableHeadlessTerminal(ptyId) !== state) {
        return null
      }
      // Why: normal history is separated from an active alternate frame, so the
      // caller's scrollback policy can be honored without painting it into alt.
      const scrollbackRows = opts.scrollbackRows ?? 0
      const snapshot = state.emulator.getSnapshot({ scrollbackRows })
      const terminalOwner = state.ownership.owner
      const pendingEscapeTailAnsi =
        state.rendererSeedSeq !== undefined
          ? state.rendererSeedEscapeTail
          : snapshot.pendingEscapeTailAnsi
      const data = snapshot.rehydrateSequences + snapshot.snapshotAnsi
      return data.length > 0 || opts.includeEmpty === true
        ? this.preferTrackedLastTitle(ptyId, {
            data,
            frameRestoreAnsi: snapshot.frameRestoreAnsi,
            cols: snapshot.cols,
            rows: snapshot.rows,
            cwd: snapshot.cwd ?? this.terminalCwds.cwdOf(ptyId),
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
          })
        : null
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
    return state && state.outputSequence >= parsedThroughSeq ? state.emulator.colorState : undefined
  }

  /** Never awaits writeChain either; an image still in a parse backlog stays blank. */
  readPlaceholderImageCommands(ptyId: string, imageIds: ReadonlySet<number>): string[] {
    return this.headlessTerminals.get(ptyId)?.placeholderImages.replayCommands(imageIds) ?? []
  }

  // An exited PTY's held model answers only while no live PTY has taken its id.
  private readableHeadlessTerminal(ptyId: string): RuntimeHeadlessTerminal | undefined {
    const held = this.headlessExitHolds.get(ptyId)
    return (
      this.headlessTerminals.get(ptyId) ??
      (this.ptysById.get(ptyId)?.connected === true
        ? undefined
        : (held?.exited ??
          (held && !this.ptysById.has(ptyId)
            ? this.prunedRemoteScreens.heldFrame(ptyId, held)
            : undefined)))
    )
  }

  /** Keeps the PTY's model readable through its exit until released, so a stream mid-publication can still serialize it. */
  holdHeadlessTerminalThroughExit(ptyId: string): () => void {
    const hold = this.headlessExitHolds.get(ptyId) ?? { count: 0, exited: null }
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
      this.headlessExitHolds.delete(ptyId)
      if (hold.exited) {
        disposeHeadlessEmulator(hold.exited)
        hold.exited = null
      }
    }
  }

  protected disposeHeadlessTerminalOnExit(ptyId: string): void {
    this.prunedRemoteScreens.retire(ptyId)
    const hold = this.headlessExitHolds.get(ptyId)
    const state = this.headlessTerminals.get(ptyId)
    if (!hold || !state) {
      this.disposeHeadlessTerminal(ptyId)
      return
    }
    this.headlessHydrationState.delete(ptyId)
    // Out of the live map, so a same-id PTY starts fresh; the last hold's release disposes the emulator.
    this.detachHeadlessTerminal(ptyId, state)
    if (hold.exited) {
      disposeHeadlessEmulator(hold.exited)
    }
    hold.exited = state
  }

  protected disposeHeadlessTerminal(ptyId: string): void {
    this.prunedRemoteScreens.forget(ptyId)
    this.headlessHydrationState.delete(ptyId)
    const state = this.headlessTerminals.get(ptyId)
    if (!state) {
      return
    }
    this.detachHeadlessTerminal(ptyId, state)
    disposeHeadlessEmulator(state)
  }

  private detachHeadlessTerminal(ptyId: string, state: RuntimeHeadlessTerminal): void {
    this.headlessTerminals.delete(ptyId)
    // Sever reply forwarding before queued writes finish so reused PTY ids cannot receive stale replies.
    state.emulator.disableQueryReplyForwarding()
    state.ownership.dispose()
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
