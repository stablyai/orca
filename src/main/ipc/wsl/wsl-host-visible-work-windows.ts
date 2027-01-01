import type { WebContents } from 'electron'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'

/** A backend sender belongs to one document, even when its successor has the same window id. */
export class WslHostVisibleWorkByWindow {
  private readonly work = new Map<WebContents, readonly string[]>()

  constructor(private readonly publish: (ids: string[]) => void) {}

  report(sender: WebContents, ids: readonly string[]): void {
    if (sender.isDestroyed()) {
      return
    }
    if (!this.work.has(sender)) {
      const lifetime = abortWhenRendererGone(sender)
      lifetime.signal.addEventListener(
        'abort',
        () => {
          this.work.delete(sender)
          this.publishUnion()
        },
        { once: true }
      )
    }
    this.work.set(sender, ids)
    this.publishUnion()
  }

  private publishUnion(): void {
    this.publish([...new Set([...this.work.values()].flat())].sort())
  }
}
