import { PassThrough, type Writable } from 'node:stream'

// A paused PassThrough can accept a small write with writableLength still zero.
export function providerInputReady(input: Writable): boolean {
  if (!input.writable || input.writableLength || input.writableCorked || input.writableNeedDrain) {
    return false
  }
  if (input instanceof PassThrough && (input.readableFlowing !== true || input.readableLength)) {
    return false
  }
  return !(input instanceof ForwardedProviderInput) || input.destinationReady()
}

/** Backpressure can stop at an intermediate pipe before it reaches the SDK's stdin. */
export class ForwardedProviderInput extends PassThrough {
  private destination?: Writable

  forwardTo(destination: Writable, options?: { end: boolean }): void {
    this.destination = destination
    this.pipe(destination, options)
  }

  destinationReady(): boolean {
    return !!this.destination && providerInputReady(this.destination)
  }
}
