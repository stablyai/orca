import { supersededGrabMode } from '../../../browser/element-grab/browser-grab-mode-admission'
import type { BrowserSetGrabModeResult } from '../../../../shared/browser/element-grab/browser-grab-types'
import type { BrowserCommandTargetParams } from './browser-command-contracts'
import {
  PageAdmissionCancelledError,
  setPageAdmissionSignal
} from './browser-page-admission-cancel'

/** Cancelling aborts the enable's own wait for page admission, which releases its page claim. */
type PendingGrabEnable = { cancelled: boolean; admission: AbortController }
// Viewers hold at most a few enables each; the cap only bounds a misbehaving client.
const MAX_PENDING_GRAB_ENABLES = 64

/** The addressed operation: the same request ID on another page or workspace is another request. */
function pendingEnableKey(
  params: BrowserCommandTargetParams & { requestId?: string }
): string | null {
  return params.requestId === undefined
    ? null
    : JSON.stringify([params.page ?? null, params.worktree ?? null, params.requestId])
}

/** Tracks request-bound grab enables while waiting for page admission before the sequencer owns them. */
export class PendingGrabEnables {
  private readonly entries = new Map<string, PendingGrabEnable>()

  async admit(
    params: BrowserCommandTargetParams & { enabled: boolean; requestId?: string },
    run: () => Promise<BrowserSetGrabModeResult>
  ): Promise<BrowserSetGrabModeResult> {
    const key = pendingEnableKey(params)
    if (!params.enabled || key === null) {
      return run()
    }
    // A repeat of a request still waiting would slip past the one cancel that request gets.
    if (this.entries.has(key) || this.entries.size >= MAX_PENDING_GRAB_ENABLES) {
      return supersededGrabMode()
    }
    const pending: PendingGrabEnable = { cancelled: false, admission: new AbortController() }
    this.entries.set(key, pending)
    setPageAdmissionSignal(params, pending.admission.signal)
    try {
      return await run()
    } catch (error) {
      // Cancelled while waiting for its page: settle now so the viewer's later input is not held.
      if (pending.cancelled && error instanceof PageAdmissionCancelledError) {
        return supersededGrabMode()
      }
      throw error
    } finally {
      if (this.entries.get(key) === pending) {
        this.entries.delete(key)
      }
    }
  }

  /** Claims the pending enable once page admission finishes; returns true if already cancelled. */
  takeIfCancelled(params: BrowserCommandTargetParams & { requestId?: string }): boolean {
    const key = pendingEnableKey(params)
    const pending = key === null ? undefined : this.entries.get(key)
    if (pending?.cancelled) {
      return true
    }
    if (key !== null && pending && this.entries.get(key) === pending) {
      this.entries.delete(key)
    }
    return false
  }

  cancel(params: BrowserCommandTargetParams & { requestId?: string }): boolean {
    const key = pendingEnableKey(params)
    const pending = key === null ? undefined : this.entries.get(key)
    if (!pending) {
      return false
    }
    pending.cancelled = true
    pending.admission.abort()
    return true
  }
}
