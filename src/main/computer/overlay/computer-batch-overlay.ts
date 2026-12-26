import { app, globalShortcut, systemPreferences } from 'electron'
import { join } from 'node:path'
import {
  COMPUTER_BATCH_APPROVAL_TIMEOUT_MS,
  type ComputerBatchApprovalRequest,
  type ComputerBatchResult,
  type ComputerBatchStepEvent
} from '#shared/computer/computer-batch-types'
import {
  IDLE_COMPUTER_OVERLAY_STATE,
  type ComputerOverlayAction,
  type ComputerOverlayState
} from '#shared/computer/computer-overlay-types'
import { getSecretStore } from '#shared/secure-storage/secret-store'
import {
  createComputerBatchApprovalPrompt,
  type ComputerBatchApprovalPrompt
} from '../batch/computer-batch-approval-prompt'
import {
  createComputerBatchApprovals,
  type ComputerBatchApprovals
} from '../batch/computer-batch-approvals'
import {
  setComputerBatchOversight,
  stopComputerBatchRun,
  type ComputerBatchOversight
} from '../batch/computer-batch-oversight'
import { mainI18n } from '../../i18n/main-i18n'
import { callComputerSidecarCancelRun } from '../sidecar-transport/sidecar-client'
import {
  createDoublePressDetector,
  overlayStateForBegin,
  overlayStateForEnd,
  overlayStateForStep
} from './computer-overlay-model'
import { ComputerOverlayWindow } from './computer-overlay-window'

const STOP_KEY = 'Escape'
// Long enough to read "Done" or "Stopped", short enough not to sit over the user's work.
const LINGER_MS = 1200
const APPROVAL_MIN_ANSWER_MS = 500
// Why: a batch allowed to control Orca could press Allow on the next question itself.
const OWN_BUNDLE_ID = /^com\.stablyai\.orca(\.|$)/
// Less than half the cursor's 150 ms glide: enough to see where it is heading, and the design's budget per pointer step.
const POINTER_LEAD_MS = 60

/** Shows each running batch on screen, with a stop button, a stop key and the approval question. */
class ComputerBatchOverlay implements ComputerBatchOversight {
  private readonly window = new ComputerOverlayWindow((action) => this.handleAction(action))
  private state: ComputerOverlayState = IDLE_COMPUTER_OVERLAY_STATE
  private runId: string | null = null
  private readonly prompt: ComputerBatchApprovalPrompt
  private hideTimer: ReturnType<typeof setTimeout> | null = null
  private stopKeyHeld = false

  constructor() {
    this.prompt = createComputerBatchApprovalPrompt({
      // Why lazy: the profile path and the keychain are not ready when the overlay is installed.
      approvals: { grant: (allowed, commit) => userApprovals().grant(allowed, commit) },
      timeoutMs: COMPUTER_BATCH_APPROVAL_TIMEOUT_MS,
      minAnswerMs: APPROVAL_MIN_ANSWER_MS,
      onChange: (pending) => {
        const next: ComputerOverlayState = { ...this.state, phase: pending ? 'asking' : 'running' }
        delete next.approval
        this.show(
          pending ? { ...next, approval: { id: pending.id, name: pending.app.name } } : next
        )
      }
    })
  }

  begin(run: { runId: string; app?: string; say?: string; stepCount: number }): void {
    this.clearHideTimer()
    this.runId = run.runId
    this.window.cover(undefined)
    this.registerStopKey()
    this.show(overlayStateForBegin(run, { stopKey: this.stopKeyHeld }))
  }

  step(event: ComputerBatchStepEvent): void {
    if (event.runId !== this.runId) {
      return
    }
    // A keyboard step has no geometry; the overlay stays on the display of the last step that had one.
    if (event.window) {
      this.window.cover(event.window)
    }
    this.show(overlayStateForStep(this.state, event, this.window.getArea()))
  }

  end(runId: string, result: ComputerBatchResult | null): void {
    if (runId !== this.runId) {
      return
    }
    this.runId = null
    this.prompt.cancel()
    this.releaseStopKey()
    this.show(overlayStateForEnd(this.state, result))
    this.hideTimer = setTimeout(() => this.show(IDLE_COMPUTER_OVERLAY_STATE), LINGER_MS)
  }

  async approvedApps(): Promise<string[]> {
    return (await userApprovals().list()).map((known) => known.bundleId)
  }

  askApproval(runId: string, request: ComputerBatchApprovalRequest): Promise<boolean> {
    // Why canShow: a question nobody can see would only hold the batch until it times out.
    if (runId !== this.runId || OWN_BUNDLE_ID.test(request.bundleId) || !this.window.canShow()) {
      return Promise.resolve(false)
    }
    return this.prompt.ask(request)
  }

  cancelApproval(runId?: string): boolean {
    return (runId === undefined || runId === this.runId) && this.prompt.cancel()
  }

  approvalPending(): boolean {
    return this.prompt.pending() !== null
  }

  pointerLeadMs(): number {
    const still = systemPreferences.getAnimationSettings().prefersReducedMotion
    return this.window.canShow() && !still ? POINTER_LEAD_MS : 0
  }

  private handleAction(action: ComputerOverlayAction): void {
    if (action.type === 'approval') {
      this.prompt.answer(action.id, action.allow === true)
    } else if (action.type === 'stop') {
      this.stop()
    }
  }

  private stop(): void {
    const runId = this.runId
    if (runId) {
      void stopComputerBatchRun(runId, async (id) => {
        return (await callComputerSidecarCancelRun(id ? { runId: id } : {})).cancelled
      }).catch(() => {})
    }
  }

  private show(state: ComputerOverlayState): void {
    this.state = state
    this.window.setState({ ...state, language: mainI18n.resolvedLanguage ?? mainI18n.language })
  }

  // Why only while a batch runs and only on a visible desktop: a global Esc takes the key from every app.
  private registerStopKey(): void {
    if (this.stopKeyHeld || !this.window.canShow()) {
      return
    }
    const isSecondPress = createDoublePressDetector()
    this.stopKeyHeld = globalShortcut.register(STOP_KEY, () => {
      if (isSecondPress(performance.now())) {
        this.stop()
      }
    })
  }

  private releaseStopKey(): void {
    if (this.stopKeyHeld) {
      globalShortcut.unregister(STOP_KEY)
      this.stopKeyHeld = false
    }
  }

  private clearHideTimer(): void {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer)
      this.hideTimer = null
    }
  }
}

let approvals: ComputerBatchApprovals | null = null
let overlay: ComputerBatchOverlay | null = null

function userApprovals(): ComputerBatchApprovals {
  approvals ??= createComputerBatchApprovals({
    filePath: join(app.getPath('userData'), 'computer-batch-approvals'),
    secrets: getSecretStore()
  })
  return approvals
}

/** The Settings list reads and removes through this; nothing outside the overlay's prompt can add. */
export function getComputerBatchApprovals(): Pick<ComputerBatchApprovals, 'list' | 'revoke'> {
  return userApprovals()
}

/** Desktop only: a headless host leaves batches without an overlay, and so without approvals. */
export function installComputerBatchOverlay(): void {
  overlay ??= new ComputerBatchOverlay()
  setComputerBatchOversight(overlay)
}
