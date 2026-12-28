import type { PtyCallbacks, PtyTransport } from '../../pty-transport-types'

type ConnectOptions = Parameters<PtyTransport['connect']>[0]
type AttachOptions = Parameters<PtyTransport['attach']>[0]

type OpeningMark = { readonly epoch: number; readonly callbacks: PtyCallbacks }

/** Which open of the pane is the latest, and what it was asked with. Opens overlap during remounts, and only the latest may bind a terminal. */
export class PaneOpenings {
  private latestEpoch = 0
  private latestAttach = 0
  private paneCallbacks: PtyCallbacks = {}
  private connectOptions: ConnectOptions | null = null
  private attachOptions: AttachOptions | null = null

  get epoch(): number {
    return this.latestEpoch
  }

  /** Counts attaches and leaves only: a connect does not outdate the attach before it. */
  get attachNumber(): number {
    return this.latestAttach
  }

  get callbacks(): PtyCallbacks {
    return this.paneCallbacks
  }

  get lastConnect(): ConnectOptions | null {
    return this.connectOptions
  }

  /** The object itself, not a copy: a resize writes into it while the attach still runs. */
  get lastAttach(): AttachOptions | null {
    return this.attachOptions
  }

  isCurrent(epoch: number): boolean {
    return this.latestEpoch === epoch
  }

  isCurrentAttach(attachNumber: number): boolean {
    return this.latestAttach === attachNumber
  }

  beginConnect(options: ConnectOptions): number {
    this.latestEpoch += 1
    this.connectOptions = options
    this.attachOptions = null
    this.paneCallbacks = options.callbacks
    return this.latestEpoch
  }

  /** Until `acceptAttach`, the pane still answers to the callbacks of the open before. */
  beginAttach(): number {
    this.latestAttach += 1
    this.latestEpoch += 1
    return this.latestEpoch
  }

  acceptAttach(options: AttachOptions): void {
    this.attachOptions = options
    this.paneCallbacks = options.callbacks
  }

  leave(): void {
    this.latestEpoch += 1
    this.latestAttach += 1
  }

  dropCallbacks(): void {
    this.paneCallbacks = {}
  }

  mark(): OpeningMark {
    return { epoch: this.latestEpoch, callbacks: this.paneCallbacks }
  }

  /** Stricter than `isCurrent`: also false once the pane answers to other callbacks. */
  owns(mark: OpeningMark): boolean {
    return this.latestEpoch === mark.epoch && this.paneCallbacks === mark.callbacks
  }
}
