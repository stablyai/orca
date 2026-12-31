import type { PtySessionLifecycle } from '../../../shared/terminal/pty/lifecycle/pty-listed-session'
import type { PtyModelRestoreNeededEvent } from '../../../shared/terminal/replay/pty-model-restore-marker'
import type { TerminalSideEffectBatch } from '../../../shared/terminal/output/terminal-side-effect-facts'

export type PtyStreamEventsApi = {
  onData: (
    callback: (data: {
      id: string
      data: string
      seq?: number
      rawLength?: number
      transformed?: boolean
      background?: boolean
      droppedOutput?: boolean
      midEscape?: true | 'unknown'
    }) => void
  ) => () => void
  onReplay: (callback: (data: { id: string; data: string }) => void) => () => void
  /** Out-of-band byte-drop signal; restore the model snapshot instead of waiting on pty:data. */
  onModelRestoreNeeded: (callback: (event: PtyModelRestoreNeededEvent) => void) => () => void
  /** Hidden PTYs that printed output main dropped (throttled, batched); bytes are not included. */
  onHiddenOutputActivity: (callback: (event: { ids: string[] }) => void) => () => void
  /** Covers only PTYs whose bytes transit local main. */
  onSideEffect: (callback: (batch: TerminalSideEffectBatch) => void) => () => void
  /** Title-only replay snapshot for (re)attach; attention facts never replay. */
  getSideEffectSnapshot: (id: string) => Promise<TerminalSideEffectBatch | null>
  onExit: (
    callback: (data: {
      id: string
      code: number
      preserveRendererBinding?: boolean
      /** Which lifetime of `id` died; absent when the execution host predates the field. */
      incarnationId?: string
      hostId?: string
      /** Set only when the owning relay disowned this id; never a claim that the process died. */
      ptySourceDisowned?: true
      /** Main stopped this PTY so a new process could take its pane; the pane is not dying. */
      replacedByRestart?: true
      /** A sleep given up earlier ended it after all: keep the pane asleep. */
      sleptLate?: true
      /** Its terminal host went away unexpectedly; keep the pane and cold-restore on reveal. */
      hostLost?: true
      /** The computer was shutting down: keep the pane and start nothing in it by itself. */
      hostStopping?: true
    }) => void
  ) => () => void
  onSpawned: (callback: (data: PtySessionLifecycle) => void) => () => void
  /** Main detached this PTY from this window (moved elsewhere); drop cumulative ACK totals. */
  onDetached?: (callback: (data: { id: string }) => void) => () => void
  /** Held input submitted during a window move was refused (paused, oversized, or provider failure). */
  onHeldInputRefused?: (
    callback: (data: { id: string; chars: number; reason: string }) => void
  ) => () => void
}
