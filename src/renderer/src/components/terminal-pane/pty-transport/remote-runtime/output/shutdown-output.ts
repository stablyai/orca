import type { PtyDataMeta } from '../../delivery/pty-dispatcher'
import type { createPtyOutputProcessor } from '../../output/pty-output-processor'
import type { PtyTransport } from '../../pty-transport-types'
import {
  drainRolledBackPtyShutdownData,
  isPtyDataHandlerShutdownPending,
  ptyDataHandlers,
  ptyReplayHandlers,
  ptyShutdownLifecycleHandlers
} from '../../shutdown/pty-shutdown-data-suspension'
import { snapshotReplayOptions } from './snapshot-replay-options'

type PtyOutputProcessor = ReturnType<typeof createPtyOutputProcessor>
type PaneCallbacks = Parameters<PtyTransport['connect']>[0]['callbacks']

/** Registers the pane's output handlers for a PTY, so output that arrives while a shutdown is undecided can be kept. */
export class ShutdownOutput {
  // Why stable objects: unregister compares identity, so it never removes the handlers of a newer pane.
  /** Live output enters here too, not only output kept during a shutdown. */
  readonly receive: (data: string, meta?: PtyDataMeta) => void
  private readonly replay: (data: string) => void
  private readonly lifecycle: { pause: () => void; rollback: () => void; commit: () => void }

  constructor(processor: PtyOutputProcessor, currentCallbacks: () => PaneCallbacks) {
    this.receive = (data, meta) => {
      processor.processData(data, currentCallbacks(), undefined, meta)
    }
    // Why a snapshot: nothing else is buffered as replay during a shutdown.
    this.replay = (data) => {
      processor.processData(data, currentCallbacks(), snapshotReplayOptions())
    }
    this.lifecycle = {
      pause: processor.pausePendingSideEffects,
      rollback: processor.flushPendingSideEffects,
      commit: processor.clearAccumulatedState
    }
  }

  /** May deliver kept output at once, when an earlier shutdown was rolled back. */
  register(ptyId: string): void {
    ptyDataHandlers.set(ptyId, this.receive)
    ptyReplayHandlers.set(ptyId, this.replay)
    ptyShutdownLifecycleHandlers.set(ptyId, this.lifecycle)
    if (!isPtyDataHandlerShutdownPending(ptyId)) {
      drainRolledBackPtyShutdownData(ptyId)
    }
  }

  unregister(ptyId: string | null): void {
    if (!ptyId) {
      return
    }
    if (ptyDataHandlers.get(ptyId) === this.receive) {
      ptyDataHandlers.delete(ptyId)
    }
    if (ptyReplayHandlers.get(ptyId) === this.replay) {
      ptyReplayHandlers.delete(ptyId)
    }
    if (ptyShutdownLifecycleHandlers.get(ptyId) === this.lifecycle) {
      ptyShutdownLifecycleHandlers.delete(ptyId)
    }
  }
}
