import { HeadlessEmulatorGate } from '../output/headless-emulator-gate'
import type { EndpointLoss } from '../output/provider-sequence-reconciliation'
import { OrcaRuntimeWithStopRequestedPtyIds } from '../../construction/runtime-service-state'
import type { TerminalKittyKeyboardModeTracker } from '../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import type { PtyProviderBufferSnapshot } from '../../../providers/pty/provider-contract'
import {
  advancePartialEscapeTailWithState,
  GROUND_PARTIAL_ESCAPE_TAIL_STATE,
  type PartialEscapeTailState
} from '../../../../shared/terminal/protocol/escape/terminal-partial-escape-tail'
import type { PreScannedEscapeBoundary } from '../../../ipc/pty/delivery/pty-escape-boundary'
import type {
  ProviderBufferAcquisition,
  RuntimeHeadlessTerminal,
  RuntimeVisibleTerminalState
} from '../records/runtime-terminal-state-records'

export abstract class TerminalOutputResources extends OrcaRuntimeWithStopRequestedPtyIds {
  protected headlessTerminals = new Map<string, RuntimeHeadlessTerminal>()

  protected readonly headlessEmulatorGate = new HeadlessEmulatorGate(
    this.headlessTerminals,
    (ptyId) => {
      this.headlessHydrationState.set(ptyId, 'incomplete')
      this.providerSnapshotPreferredPtys.add(ptyId)
    }
  )

  protected ptyOutputSequenceById = new Map<string, number>()

  protected providerSequenceInitializedPtys = new Set<string>()

  protected providerSequenceOffsetByPtyId = new Map<string, number>()

  /** PTYs awaiting provider-offset re-anchor after endpoint loss, oldest loss first. */
  protected providerSequenceEndpointLossesByPtyId = new Map<string, EndpointLoss[]>()

  /** The daemon's output count when main reattached to a running process, in the daemon's numbering. */
  protected reattachedProviderSequenceByPtyId = new Map<string, number>()

  protected providerSnapshotPreferredPtys = new Set<string>()

  protected providerModeTrackersByPtyId = new Map<string, TerminalKittyKeyboardModeTracker>()

  protected providerModeSnapshotScansByPtyId = new Map<
    string,
    { tracker: TerminalKittyKeyboardModeTracker; pendingCaptures: number }
  >()

  protected providerBufferAcquisitionsByPtyId = new Map<
    string,
    { ansi?: ProviderBufferAcquisition; visible?: ProviderBufferAcquisition }
  >()

  protected providerVisibleStateByPtyId = new Map<string, RuntimeVisibleTerminalState>()

  protected providerVisibleStateReadsByPtyId = new Map<
    string,
    { generation: number; promise: Promise<RuntimeVisibleTerminalState | null> }
  >()

  protected providerVisibleRetryAtByPtyId = new Map<string, number>()

  /** PTYs whose screen has shown no agent dialog since this runtime attached; their restored permission waits are spent. */
  protected restoredAgentDialogRuledOutPtys = new Set<string>()

  protected providerSnapshotsWithLiveModeTransition = new WeakSet<PtyProviderBufferSnapshot>()

  /** Forgets the provider frame facts of a PTY whose screen restarts or ends. */
  protected forgetProviderVisibleState(ptyId: string): void {
    this.providerVisibleStateByPtyId.delete(ptyId)
    this.providerVisibleRetryAtByPtyId.delete(ptyId)
    this.restoredAgentDialogRuledOutPtys.delete(ptyId)
  }

  protected ptyLifecycleGenerationById = new Map<string, number>()

  protected nextPtyLifecycleGeneration = 1

  // Shared per-PTY partial-escape tail for headless emulation and renderer delivery boundary tracking.
  protected ptyEscapeTailByPtyId = new Map<string, PartialEscapeTailState>()

  // Single-slot handoff from synchronous onPtyData into the immediately following acceptPtyDataForRenderer call.
  protected lastPtyEscapeBoundary:
    | ({ ptyId: string; data: string } & PreScannedEscapeBoundary)
    | null = null

  protected clearPtyEscapeTail(ptyId: string): void {
    this.ptyEscapeTailByPtyId.delete(ptyId)
    if (this.lastPtyEscapeBoundary?.ptyId === ptyId) {
      this.lastPtyEscapeBoundary = null
    }
  }

  /** Advance the per-PTY partial-escape tail once and cache its boundary transition for immediate delivery handoff. */
  protected advancePtyEscapeTailForChunk(
    ptyId: string,
    data: string
  ): { before: string; after: string } {
    const previous = this.ptyEscapeTailByPtyId.get(ptyId) ?? GROUND_PARTIAL_ESCAPE_TAIL_STATE
    const next = advancePartialEscapeTailWithState(previous.tail, data)
    if (next.tail.length > 0) {
      this.ptyEscapeTailByPtyId.set(ptyId, next)
    } else {
      this.ptyEscapeTailByPtyId.delete(ptyId)
    }
    this.lastPtyEscapeBoundary = {
      ptyId,
      data,
      beforeStatePrefix: previous.statePrefix,
      afterStatePrefix: next.statePrefix
    }
    return { before: previous.tail, after: next.tail }
  }

  /** Consume the escape-boundary transition pre-scanned by the just-finished onPtyData call for this chunk. */
  consumeLastPtyEscapeBoundary(ptyId: string, data: string): PreScannedEscapeBoundary | undefined {
    const cached = this.lastPtyEscapeBoundary
    if (cached === null || cached.ptyId !== ptyId || cached.data !== data) {
      return undefined
    }
    this.lastPtyEscapeBoundary = null
    return cached
  }

  // Missing history can be retried even when all live bytes reached the mirror.
  protected headlessHydrationState = new Map<string, 'pending' | 'done' | 'incomplete'>()

  protected readonly ptyLifecycleCancellation = new Map<string, AbortController>()
  protected getPtyLifecycleSignal(ptyId: string): AbortSignal {
    let controller = this.ptyLifecycleCancellation.get(ptyId)
    if (!controller) {
      controller = new AbortController()
      this.ptyLifecycleCancellation.set(ptyId, controller)
    }
    return controller.signal
  }

  getPtyOutputSequence(ptyId: string): number {
    return this.ptyOutputSequenceById.get(ptyId) ?? 0
  }

  protected getPtyLifecycleGeneration(ptyId: string): number {
    const existing = this.ptyLifecycleGenerationById.get(ptyId)
    if (existing !== undefined) {
      return existing
    }
    const generation = this.nextPtyLifecycleGeneration++
    this.ptyLifecycleGenerationById.set(ptyId, generation)
    return generation
  }
}
