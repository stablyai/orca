import { AsyncLocalStorage } from 'node:async_hooks'
import { BrowserError } from './browser-error'

/** Follows one click from Orca's queue to the page, so a failure can say whether input was sent. */
export class ClickDelivery {
  private phase: 'untracked' | 'queued' | 'sent' | 'delivered' = 'untracked'
  private withdrawn = false
  urlBefore: string | undefined
  /** Null when the page was gone afterwards; undefined when this route does not report it. */
  urlAfter: string | null | undefined

  constructor(private readonly onProgress: (phase: 'sent' | 'delivered') => void) {}

  /** This route calls `send` before any input, so until then the click has provably not happened. */
  queue(): void {
    this.phase = 'queued'
  }

  /** Call right before input can reach the page. */
  send(url: string | undefined): void {
    if (this.withdrawn) {
      throw new BrowserError(
        'browser_click_withdrawn',
        'The click already failed and was not sent.'
      )
    }
    this.phase = 'sent'
    this.urlBefore = url
    this.onProgress('sent')
  }

  confirm(): void {
    this.phase = 'delivered'
    this.onProgress('delivered')
  }

  get delivered(): boolean {
    return this.phase === 'delivered'
  }

  /** True when nothing was sent; the click then can no longer be sent either. */
  withdraw(): boolean {
    this.withdrawn = this.phase === 'queued'
    return this.withdrawn
  }
}

const activeDelivery = new AsyncLocalStorage<ClickDelivery>()

export function runWithClickDelivery<T>(delivery: ClickDelivery, run: () => T): T {
  return activeDelivery.run(delivery, run)
}

/** Read it before queueing: a queued command runs in the context of the command ahead of it. */
export function getClickDelivery(): ClickDelivery | undefined {
  return activeDelivery.getStore()
}
