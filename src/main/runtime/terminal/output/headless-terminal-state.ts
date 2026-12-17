import { OrcaRuntimeWithMaybeHydrateHeadlessFromRenderer } from './headless-terminal-hydration'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import { onHeadlessReady, type HeadlessTerminalModel } from './headless-emulator-gate'
import type { HeadlessEmulatorOptions } from '../../../daemon/emulation/headless-emulator'
import { shouldForwardHeadlessTerminalQueryReply } from './headless-terminal-query-reply-policy'
import {
  isNativeWindowsConptyPty,
  shouldModelAnswerHiddenPtyQueries
} from './terminal-model-query-authority'
import { getTerminalViewAttributes } from '../view/terminal-view-attribute-store'
import { PtyShellOwnershipMirror } from '../query/pty-shell-ownership-mirror'
import { PROCESS_BOUNDARY_GROUND } from '../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { release } from 'node:os'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import {
  windowsPtyForOwnerMachine,
  type XtermConptyOptions
} from '../../../../shared/terminal/pty/native-process/xterm-conpty-options'
import { getRegisteredSshState } from '../../../ssh/targets/ssh-target-registry'

export abstract class OrcaRuntimeWithCreatePtyHeadlessTerminalState extends OrcaRuntimeWithMaybeHydrateHeadlessFromRenderer {
  /** SSH and paired-runtime panes run on their host's PTY, so the ConPTY model follows that machine. */
  private windowsPtyForHeadlessPty(ptyId: string): XtermConptyOptions | undefined {
    // Why the id too: main's copy starts on the first byte, before a restored relay PTY has a record.
    const sshConnectionId =
      this.ptysById.get(ptyId)?.connectionId || parseAppSshPtyId(ptyId)?.connectionId
    if (sshConnectionId) {
      return windowsPtyForOwnerMachine(getRegisteredSshState(sshConnectionId)?.remotePlatform)
    }
    // Paired-server panes never stream into this process's runtime.
    if (isRemoteRuntimePtyId(ptyId)) {
      return undefined
    }
    return windowsPtyForOwnerMachine(process.platform, release())
  }

  /** Headless and phone replies share the per-agent reply policy desktop applies in its renderer. */
  shouldForwardTerminalQueryReply(ptyId: string, reply: string): boolean {
    return shouldForwardHeadlessTerminalQueryReply(
      this.ptysById.get(ptyId)?.launchAgent ?? this.getPaneAgentForTuiIdle(ptyId),
      reply
    )
  }

  /** Create runtime emulators with query forwarding and ConPTY DA1 override for seed, hydration and live bytes; daemon emulators use another factory. */
  protected getOrCreateHeadlessTerminal(
    ptyId: string,
    size?: { cols: number; rows: number }
  ): HeadlessTerminalModel {
    const existing = this.headlessEmulatorGate.get(ptyId)
    if (existing) {
      return existing
    }
    const dims = size ?? this.getTerminalSize(ptyId) ?? { cols: 80, rows: 24 }
    let state: RuntimeHeadlessTerminal | null = null
    const pathFlavor = this.pathFlavorForPty(this.ptysById.get(ptyId))
    // When the owning daemon holds authoritative scrollback, avoid duplicating 5,000 rows (~5.7 MiB/terminal) in main.
    const providerOwnsScrollback =
      this.ptyController?.canProvideAuthoritativeBufferSnapshot?.(ptyId) === true
    const options: Omit<HeadlessEmulatorOptions, 'cols' | 'rows'> = {
      scrollback: providerOwnsScrollback ? 0 : this.headlessTerminalScrollbackRows,
      pathFlavor,
      remotePosixFileUriAuthority:
        !!this.ptysById.get(ptyId)?.connectionId && pathFlavor !== 'win32',
      wslDistro: this.ptysById.get(ptyId)?.connectionId
        ? undefined
        : (this.wslDistroByPtyId.get(ptyId) ?? this.ptysById.get(ptyId)?.wslDistro ?? undefined),
      windowsPty: this.windowsPtyForHeadlessPty(ptyId),
      // Use provider input for query replies to retain shell-ready/SSH routing without interactive echo metering.
      onQueryReply: (reply) => {
        // Queued links can outlive disposal; only the current state may reply to a reused PTY id.
        if (state !== null && this.headlessTerminals.get(ptyId) === state) {
          if (!this.shouldForwardTerminalQueryReply(ptyId, reply)) {
            return
          }
          // Query replies reach the current PTY reader while automatic startup commands wait for readiness.
          this.ptyController?.write(ptyId, reply, 'query-reply')
        }
      }
    }
    return this.headlessEmulatorGate.start(ptyId, (HeadlessEmulator) => {
      const createEmulator = (cols: number, rows: number) => {
        const emulator = new HeadlessEmulator({ ...options, cols, rows })
        if (isNativeWindowsConptyPty(ptyId)) {
          emulator.installConptyPrimaryDeviceAttributesOverride()
        }
        // Read latest viewer attributes at parse time; remain silent before the first push.
        emulator.installViewAttributeResponder(() => getTerminalViewAttributes())
        const viewAttributes = getTerminalViewAttributes()
        if (viewAttributes) {
          emulator.applyPushedViewAttributes(viewAttributes)
        }
        return emulator
      }
      const constructed: RuntimeHeadlessTerminal = {
        emulator: createEmulator(dims.cols, dims.rows),
        createEmulator,
        outputSequence: 0,
        writeChain: Promise.resolve(),
        providerOwnsScrollback,
        ownership: new PtyShellOwnershipMirror(async () => {
          const controller = this.ptyController
          const lifecycleGeneration = this.getPtyLifecycleGeneration(ptyId)
          if (
            !controller?.confirmShellForeground ||
            this.headlessTerminals.get(ptyId) !== constructed
          ) {
            return false
          }
          const confirmed = await controller.confirmShellForeground(ptyId)
          return (
            confirmed &&
            this.headlessTerminals.get(ptyId) === constructed &&
            this.getPtyLifecycleGeneration(ptyId) === lifecycleGeneration
          )
        })
      }
      state = constructed
      return state
    })
  }

  protected ensureNativeWindowsConptyDa1Override(ptyId: string): void {
    if (isNativeWindowsConptyPty(ptyId)) {
      onHeadlessReady(this.headlessEmulatorGate.get(ptyId), (state) =>
        state.emulator.installConptyPrimaryDeviceAttributesOverride()
      )
    }
  }

  /** Capture reply ownership synchronously at ingestion; never re-read it when the queued write runs. */
  protected shouldAnswerQueriesForLiveChunk(ptyId: string): boolean {
    return shouldModelAnswerHiddenPtyQueries({
      ptyId,
      settings: this.store?.getSettings(),
      hasRemoteViewSubscriber: this.hasRemoteTerminalViewSubscriber(ptyId)
    })
  }

  /** True when this PTY's queries go unanswered unless its single receiving remote view answers them. */
  isSoleRemoteTerminalQueryOwner(ptyId: string): boolean {
    return (
      this.terminalViewSubscribers.remoteAnsweringQueriesCount(ptyId) === 1 &&
      shouldModelAnswerHiddenPtyQueries({
        ptyId,
        settings: this.store?.getSettings(),
        hasRemoteViewSubscriber: false
      })
    )
  }

  /** Answer stateless queries a sole remote view owned at ingestion but will never receive. */
  answerYieldedTerminalQueries(ptyId: string, statelessQueryData: string): void {
    onHeadlessReady(
      this.headlessEmulatorGate.get(ptyId),
      (state) => {
        state.writeChain = state.writeChain
          .then(async () => {
            // Why drop, not retry: injecting mid-escape corrupts live parsing, and a deferred reply risks arriving after the query timed out.
            if (state.emulator.partialEscapeTailAnsi === '') {
              await state.emulator.write(statelessQueryData, { forwardQueryReplies: true })
            }
          })
          .catch(() => {})
      },
      statelessQueryData.length * 2
    )
  }

  protected replaceHeadlessTerminalAfterExecutionContextChange(
    ptyId: string,
    retryLateSeed = true
  ): void {
    this.disposeHeadlessTerminal(ptyId)
    this.providerSnapshotPreferredPtys.add(ptyId)
    // Reserve the corrected model before a renderer can claim it during the cold import.
    this.headlessHydrationState.set(ptyId, 'pending')
    const generation = this.getPtyLifecycleGeneration(ptyId)
    onHeadlessReady(this.getOrCreateHeadlessTerminal(ptyId), (state) => {
      let seedTimedOut = false
      let seeded = false
      state.writeChain = state.writeChain
        .then(async () => {
          if (this.headlessTerminals.get(ptyId) !== state) {
            return
          }
          const { snapshot, late } = await this.awaitProviderTerminalBuffer(ptyId)
          if (this.headlessTerminals.get(ptyId) !== state) {
            return
          }
          if (!snapshot) {
            seedTimedOut = late !== null
            void late?.then((landed) => {
              if (
                this.headlessTerminals.get(ptyId) !== state ||
                this.getPtyLifecycleGeneration(ptyId) !== generation
              ) {
                return
              }
              if (!retryLateSeed) {
                return
              }
              if (!landed) {
                // The provider gave nothing, so trust the live model.
                this.providerSnapshotPreferredPtys.delete(ptyId)
                this.headlessHydrationState.set(ptyId, 'done')
              } else {
                // Live bytes moved this model on, so the late image is stale; capture once more.
                this.replaceHeadlessTerminalAfterExecutionContextChange(ptyId, false)
              }
            })
            return
          }
          const data = `${snapshot.scrollbackAnsi ?? ''}${snapshot.data}`
          // Why: a newer live OSC 7 can arrive while the snapshot is in flight;
          // only seed metadata while no post-correction CWD has won the race.
          if (!this.terminalCwdByPtyId.has(ptyId)) {
            this.recordOsc7MetadataForPty(ptyId, data)
          }
          await state.emulator.write(data)
          if (this.headlessTerminals.get(ptyId) !== state) {
            return
          }
          if (snapshot.cwd !== undefined) {
            state.emulator.setCwd(snapshot.cwd)
            if (!this.terminalCwdByPtyId.has(ptyId) && snapshot.cwd?.trim()) {
              this.terminalCwdByPtyId.set(ptyId, snapshot.cwd)
            }
          }
          if (snapshot.oscLinks !== undefined) {
            state.emulator.setRestoredOscLinks(snapshot.oscLinks)
          }
          state.ownership.seedOwner(snapshot.terminalOwner, {
            alternateScreen: state.emulator.isAlternateScreen
          })
          state.outputSequence = snapshot.seq
          state.seedCoverage = { seq: snapshot.seq, escapeTail: snapshot.pendingEscapeTailAnsi }
          seeded = true
        })
        .catch(() => {
          // Best-effort: live bytes already chain behind this replacement state.
        })
        .finally(() => {
          // An unseeded model stays partial, so readers keep preferring the provider; a retry also dropped the bytes its predecessor held.
          if (this.headlessTerminals.get(ptyId) !== state) {
            return
          }
          if (seeded || (retryLateSeed && !seedTimedOut)) {
            this.providerSnapshotPreferredPtys.delete(ptyId)
            this.headlessHydrationState.set(ptyId, 'done')
          } else if (!retryLateSeed) {
            this.headlessHydrationState.set(ptyId, 'incomplete')
          }
        })
    })
  }

  protected resizeHeadlessTerminal(ptyId: string, cols: number, rows: number): void {
    onHeadlessReady(this.headlessEmulatorGate.get(ptyId), (state) =>
      this.resizeModel(state, cols, rows)
    )
  }

  private resizeModel(state: RuntimeHeadlessTerminal, cols: number, rows: number): void {
    const unpainted = state.unrepaintedReflowGrid
    // Why: a PTY resize off the reflowed grid makes the TUI repaint; an echo of it does not.
    if (unpainted && (unpainted.cols !== cols || unpainted.rows !== rows)) {
      state.unrepaintedReflowGrid = undefined
    }
    // Reflow joins the byte stream so snapshots cannot capture wraps from an out-of-order width change.
    state.writeChain = state.writeChain
      .then(() => {
        state.emulator.resize(cols, rows)
      })
      .catch(() => {
        // Best-effort mirror tracking; live PTY streaming must continue even
        // if xterm rejects a raced resize during teardown.
      })
  }

  /** A resize the PTY took before this mirror existed: the TUI repaints for it, so unlike a reflow it leaves the grid readable. */
  resizeHeadlessTerminalToPtyGrid(ptyId: string, cols: number, rows: number): void {
    if (cols > 0 && rows > 0) {
      this.resizeHeadlessTerminal(ptyId, cols, rows)
    }
  }

  /** Reflow to provider-proven size after early live bytes used default geometry; preserve renderer restore baselines because no pane was measured. */
  reflowHeadlessTerminalToPtyGrid(ptyId: string, cols: number, rows: number): void {
    if (cols <= 0 || rows <= 0) {
      return
    }
    onHeadlessReady(this.headlessEmulatorGate.get(ptyId), (state) => {
      const applied = state.emulator.getAppliedSize()
      this.resizeModel(state, cols, rows)
      // Why: nothing resized the PTY, so the TUI does not repaint and its cells keep the old grid.
      if (applied.cols !== cols || applied.rows !== rows) {
        state.unrepaintedReflowGrid = { cols, rows }
      }
    })
  }

  // Public: desktop-initiated clears (ipc/pty.ts) must also drop this mobile
  // mirror or a resubscribing mobile client resurrects the cleared scrollback.
  async clearHeadlessTerminalBuffer(ptyId: string): Promise<void> {
    return this.headlessEmulatorGate.run(ptyId, (state) => {
      // Queue clears after earlier output so it cannot repopulate cleared mobile scrollback.
      state.writeChain = state.writeChain.then(() => state.emulator.clearScrollback())
      return state.writeChain
    })
  }

  // Public: Reset Terminal must ground this model too; park/reveal and mobile restore from it.
  async resetHeadlessTerminalInputModes(ptyId: string): Promise<void> {
    // Why now, not on the chain: onPtyData scans live bytes into these on arrival.
    // Focus is outside their model, so the plain ground is exact.
    this.scanProviderModeTrackers(ptyId, PROCESS_BOUNDARY_GROUND)
    return this.headlessEmulatorGate.run(ptyId, (state) => {
      // Why on the chain: the ground must land after every PTY chunk already queued.
      const completion = state.writeChain.then(async () => {
        await state.emulator.write(state.ownership.groundInputModes())
        if (state.seedCoverage) {
          state.seedCoverage.escapeTail = ''
        }
      })
      state.writeChain = completion.catch(() => {})
      return completion
    })
  }
}
