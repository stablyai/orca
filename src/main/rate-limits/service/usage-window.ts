import type { BrowserWindow } from 'electron'
import type { RateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { bindRateLimitWindowListeners } from './service-window-lifecycle'

/** The desktop window usage is shown in. */
export class UsageWindow {
  current: BrowserWindow | null = null
  publishState: ((state: RateLimitState) => void) | null = null
  private detachListeners: (() => void) | null = null

  attach(
    window: BrowserWindow,
    publishState: ((state: RateLimitState) => void) | undefined,
    handlers: {
      onResume: (becameVisible: boolean) => void
      onPause: () => void
      onClosed: () => void
    }
  ): void {
    this.detachListeners?.()
    this.current = window
    this.publishState = publishState ?? null
    const detach = bindRateLimitWindowListeners(window, {
      onFocus: () => handlers.onResume(false),
      onVisible: () => handlers.onResume(true),
      onPause: handlers.onPause,
      onClosed: () => {
        if (this.detachListeners === detach) {
          this.detachListeners = null
        }
        if (this.current === window) {
          this.current = null
          handlers.onClosed()
        }
      }
    })
    this.detachListeners = detach
  }

  detach(): void {
    this.detachListeners?.()
    this.detachListeners = null
    this.current = null
  }
}
