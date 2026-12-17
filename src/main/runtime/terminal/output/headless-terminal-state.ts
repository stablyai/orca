import { HeadlessProviderSeed } from './headless-provider-seed'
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

export abstract class OrcaRuntimeWithCreatePtyHeadlessTerminalState extends HeadlessProviderSeed {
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
      // Clear any older renderer history only once earlier captures have settled.
      state.writeChain = state.writeChain.then(() => {
        this.unsequencedHistory.delete(state)
        state.emulator.clearScrollback()
      })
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
        this.unsequencedHistory.delete(state)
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
