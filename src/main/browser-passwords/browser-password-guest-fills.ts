import type { WebFrameMain } from 'electron'
import {
  BROWSER_PASSWORDS_TO_GUEST_CHANNELS,
  USERNAME_PICKER_PREFIX,
  type BrowserPasswordFillRequest,
  type BrowserPasswordFillResult
} from '#shared/browser/passwords/browser-passwords-types'

type PendingFill = {
  resolve: (result: BrowserPasswordFillResult) => void
  timer: NodeJS.Timeout
  username?: string | null
}

const FILL_REPLY_TIMEOUT_MS = 3000
const MAX_LATE_PICKS = 10

export class BrowserPasswordGuestFills {
  private readonly pending = new Map<string, PendingFill>()
  private pickedId?: string
  private readonly latePicks = new Set<string>()

  send(
    frame: WebFrameMain,
    request: BrowserPasswordFillRequest,
    onPickerTimeout: () => void
  ): Promise<BrowserPasswordFillResult> {
    const { requestId, fieldToken, username } = request
    return new Promise((resolve) => {
      this.pending.set(requestId, {
        resolve,
        username: fieldToken.startsWith(USERNAME_PICKER_PREFIX) ? username : undefined,
        timer: setTimeout(() => {
          // The renderer can still apply a delayed fill after the caller has given up.
          if (this.pending.get(requestId)?.username) {
            this.latePicks.add(requestId)
            if (this.latePicks.size > MAX_LATE_PICKS) {
              this.latePicks.delete(this.latePicks.values().next().value!)
            }
            onPickerTimeout()
          }
          this.finish({ requestId, ok: false, reason: 'field-gone' })
        }, FILL_REPLY_TIMEOUT_MS)
      })
      frame.send(BROWSER_PASSWORDS_TO_GUEST_CHANNELS.fill, request)
    })
  }

  // Accept one report during an authorized fill and the first edit to the field it filled.
  pick(requestId: string, matches: boolean): string | null | undefined {
    const fill = this.pending.get(requestId)
    if (fill?.username) {
      const username = fill.username
      fill.username = undefined
      this.pickedId = matches ? requestId : undefined
      return matches ? username : null
    }
    // After timeout only an edit can invalidate the choice. A late reply cannot confirm it.
    if (this.latePicks.delete(requestId)) {
      this.pickedId = matches ? requestId : undefined
      return matches ? undefined : null
    }
    if (!matches && this.pickedId === requestId) {
      this.pickedId = undefined
      return null
    }
    return undefined
  }

  finish(result: BrowserPasswordFillResult): void {
    const pending = this.pending.get(result.requestId)
    if (pending) {
      this.pending.delete(result.requestId)
      clearTimeout(pending.timer)
      pending.resolve(result)
    } else {
      this.latePicks.delete(result.requestId)
    }
  }

  clear(): void {
    this.latePicks.clear()
    this.pickedId = undefined
    for (const requestId of this.pending.keys()) {
      this.finish({ requestId, ok: false, reason: 'field-gone' })
    }
  }
}
