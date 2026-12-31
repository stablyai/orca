import type { RemoteRuntimeMultiplexedTerminal } from '@/runtime/hosted-terminals/streams/remote-terminal-stream-contracts'
import type { BoundTerminal } from './bound-terminal'

/** The pane's stream to the host: which subscription is the latest, and what it is ready for. */
export class StreamLink {
  private stream: RemoteRuntimeMultiplexedTerminal | null = null
  private streamHandle: string | null = null
  private latestGeneration = 0
  private inputOpenFor: number | null = null
  private gridHoldKnownFor: number | null = null
  private ready = false
  private readonly readyWaiters = new Set<(ready: boolean) => void>()

  constructor(
    private readonly bound: Pick<BoundTerminal, 'handle' | 'connected' | 'ended' | 'destroyed'>,
    private readonly readyTimeoutMs: number
  ) {}

  /** The terminal this stream was opened for. */
  get handle(): string | null {
    return this.streamHandle
  }

  get generation(): number {
    return this.latestGeneration
  }

  get isReady(): boolean {
    return this.ready
  }

  current(handle: string): RemoteRuntimeMultiplexedTerminal | null {
    return this.streamHandle === handle ? this.stream : null
  }

  isCurrent(generation: number): boolean {
    return this.latestGeneration === generation
  }

  nextGeneration(): number {
    this.latestGeneration += 1
    return this.latestGeneration
  }

  /** Late callbacks of the present stream are ignored from here on. */
  fence(): void {
    this.latestGeneration += 1
  }

  install(stream: RemoteRuntimeMultiplexedTerminal, handle: string): void {
    this.close()
    this.stream = stream
    this.streamHandle = handle
  }

  close(): void {
    this.stream?.close()
    this.forget()
    this.setReady(false)
  }

  /** For a stream the host already closed. */
  forget(): void {
    this.stream = null
    this.streamHandle = null
  }

  openInput(generation: number): void {
    this.inputOpenFor = generation
  }

  closeInput(): void {
    this.inputOpenFor = null
  }

  isInputOpenFor(generation: number): boolean {
    return this.inputOpenFor === generation
  }

  /** The host's subscribed ack proves the stream takes input; the snapshot only paints, so typing need not wait for it. */
  acceptsInput(): boolean {
    return (
      this.isInputOpenFor(this.latestGeneration) &&
      this.bound.handle !== null &&
      this.current(this.bound.handle) !== null
    )
  }

  noteGridHold(generation: number): void {
    this.gridHoldKnownFor = generation
  }

  isGridHoldKnown(): boolean {
    return this.gridHoldKnownFor === this.latestGeneration
  }

  setReady(ready: boolean): void {
    this.ready = ready
    if (ready) {
      this.settleReadyWaiters(true)
    }
  }

  /** Not ready and nothing will change that, so nobody keeps waiting. */
  markUnavailable(): void {
    this.ready = false
    this.settleReadyWaiters(false)
  }

  whenReady(): Promise<boolean> {
    if (this.ready) {
      return Promise.resolve(true)
    }
    const { destroyed, ended, connected, handle } = this.bound
    if (destroyed || ended || !connected || !handle) {
      return Promise.resolve(false)
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.readyWaiters.delete(settle)
        resolve(false)
      }, this.readyTimeoutMs)
      const settle = (ready: boolean): void => {
        clearTimeout(timer)
        resolve(ready)
      }
      this.readyWaiters.add(settle)
    })
  }

  private settleReadyWaiters(ready: boolean): void {
    for (const settle of this.readyWaiters) {
      settle(ready)
    }
    this.readyWaiters.clear()
  }
}
