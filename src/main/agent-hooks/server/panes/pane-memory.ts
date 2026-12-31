import type { PaneProgramStatus } from '../program-status/pane-program-status'
import type { PaneWaitReasons } from '../wait-reason/pane-wait-reasons'
import type { PromptSentTelemetry } from '../rows/prompt-sent-telemetry'
import type { RuntimeObservedPanes } from '../rows/runtime-observed-panes'
import type { StatusRowTiming } from '../rows/status-row-timing'
import type { LaunchAuthority } from './launch-authority'
import type { PaneStatusGate } from './pane-status-gate'

/** What this runtime remembers about each pane besides its row. It follows a moved pane and goes
 *  with a retired one. */
export class PaneMemory {
  constructor(
    private readonly parts: {
      rowTiming: Pick<StatusRowTiming, 'forgetPane' | 'movePane'>
      observedPanes: Pick<RuntimeObservedPanes, 'forget' | 'move'>
      launchAuthority: Pick<LaunchAuthority, 'forgetObservation' | 'moveObservation'>
      promptSent: Pick<PromptSentTelemetry, 'forget' | 'move'>
      paneGate: Pick<PaneStatusGate, 'liftRestartFence'>
      programStatus: Pick<PaneProgramStatus, 'forget' | 'move'>
      waitReasons?: Pick<PaneWaitReasons, 'forget' | 'move'>
    }
  ) {}

  forget(paneKey: string): void {
    this.parts.rowTiming.forgetPane(paneKey)
    this.parts.observedPanes.forget(paneKey)
    this.parts.launchAuthority.forgetObservation(paneKey)
    this.parts.promptSent.forget(paneKey)
    this.parts.paneGate.liftRestartFence(paneKey)
    this.parts.programStatus.forget(paneKey)
    this.parts.waitReasons?.forget(paneKey)
  }

  /** The restart fence moved with the pane's launch authority, before its row did. */
  move(from: string, toPaneKey: string, tabId: string | undefined): void {
    this.parts.observedPanes.move(from, toPaneKey)
    this.parts.rowTiming.movePane(from, toPaneKey)
    this.parts.programStatus.move(from, toPaneKey)
    this.parts.waitReasons?.move(from, toPaneKey)
    this.parts.launchAuthority.moveObservation(from, toPaneKey, tabId)
    this.parts.promptSent.move(from, toPaneKey)
  }
}
