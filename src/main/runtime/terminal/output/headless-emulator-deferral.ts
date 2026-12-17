import type { HeadlessSeedMetadata } from '../records/runtime-terminal-state-records'
import { OrcaRuntimeWithMaybeHydrateHeadlessFromRenderer } from './headless-terminal-hydration'
import { HeadlessEmulatorGate } from './headless-emulator-gate'
import type { PreScannedHeadlessTerminalChunk } from './pty-chunk-osc-title-prescan'

/** Queues terminal-model work that arrives before the emulator chunk, with the inputs it read on arrival. */
export abstract class OrcaRuntimeWithHeadlessEmulatorDeferral extends OrcaRuntimeWithMaybeHydrateHeadlessFromRenderer {
  protected readonly headlessEmulatorGate = new HeadlessEmulatorGate()

  override seedHeadlessTerminal(
    ptyId: string,
    data: string,
    size?: { cols: number; rows: number },
    metadata: HeadlessSeedMetadata = {},
    seededSequence = this.getPtyOutputSequence(ptyId)
  ): void {
    if (!data || !this.headlessEmulatorGate.shouldDefer(true)) {
      super.seedHeadlessTerminal(ptyId, data, size, metadata, seededSequence)
      return
    }
    const dims = size ?? this.getTerminalSize(ptyId) ?? undefined
    this.headlessEmulatorGate.defer(() =>
      super.seedHeadlessTerminal(ptyId, data, dims, metadata, seededSequence)
    )
  }

  override maybeHydrateHeadlessFromRenderer(
    ptyId: string,
    deferred?: { size: { cols: number; rows: number } | null; outputSequence: number }
  ): Promise<boolean> | null {
    if (!this.headlessEmulatorGate.shouldDefer(true)) {
      return super.maybeHydrateHeadlessFromRenderer(ptyId, deferred)
    }
    const arrival = {
      size: this.getTerminalSize(ptyId),
      outputSequence: this.getPtyOutputSequence(ptyId)
    }
    this.headlessEmulatorGate.defer(() => {
      void super.maybeHydrateHeadlessFromRenderer(ptyId, arrival)
    })
    return null
  }

  override answerYieldedTerminalQueries(ptyId: string, statelessQueryData: string): void {
    if (!this.headlessEmulatorGate.shouldDefer(false)) {
      super.answerYieldedTerminalQueries(ptyId, statelessQueryData)
      return
    }
    this.headlessEmulatorGate.defer(() =>
      super.answerYieldedTerminalQueries(ptyId, statelessQueryData)
    )
  }

  protected override trackHeadlessTerminalData(
    ptyId: string,
    data: string,
    outputSequence: number,
    forwardQueryReplies = false,
    preScanned?: PreScannedHeadlessTerminalChunk,
    deferred?: { size: { cols: number; rows: number } | null; outputObservedAt: number }
  ): void {
    if (!this.headlessEmulatorGate.shouldDefer(true)) {
      super.trackHeadlessTerminalData(
        ptyId,
        data,
        outputSequence,
        forwardQueryReplies,
        preScanned,
        deferred
      )
      return
    }
    const arrival = { size: this.getTerminalSize(ptyId), outputObservedAt: Date.now() }
    this.headlessEmulatorGate.defer(() =>
      super.trackHeadlessTerminalData(
        ptyId,
        data,
        outputSequence,
        forwardQueryReplies,
        preScanned,
        arrival
      )
    )
  }
}
