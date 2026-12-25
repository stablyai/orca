import { ignoreProviderTransportError, type ProviderInputAtExit } from './provider-child'
import type { Writable } from 'node:stream'
import type { ForwardedProviderInput } from './provider-input-readiness'

/** CLI input must survive H's exit and release its connection when the CLI retires. */
export function pipeDirectProviderInput(
  destination: Writable | undefined,
  input: ForwardedProviderInput,
  onFinish: () => void,
  onEnd: () => void
): {
  release: () => void
  end: (watcherLost?: boolean) => ProviderInputAtExit | undefined
  onOutcome: (hasStatus: boolean) => ProviderInputAtExit | undefined
} {
  let released = false
  let endedByOrca = false
  let atExit: ProviderInputAtExit | undefined
  const onError = (error: Error): void => {
    input.destroy(error)
  }
  const onClose = (): void => {
    input.destroy()
  }
  input.on('error', ignoreProviderTransportError)
  destination?.once('close', onClose)
  if (destination?.destroyed) {
    onClose()
  }
  destination?.on('error', onError)
  destination?.once('finish', onFinish)
  input.once('end', onEnd)
  if (destination) {
    // EOF is an ownership action too: a pending fault must capture before it is delivered.
    input.forwardTo(destination, { end: false })
  }
  const release = (): void => {
    if (released) {
      return
    }
    released = true
    input.off('end', onEnd)
    destination?.off('close', onClose)
    destination?.off('finish', onFinish)
    destination?.off('error', onError)
    destination?.on('error', ignoreProviderTransportError)
    input.unpipe(destination)
    destination?.destroy()
  }
  return {
    release,
    // Ends the CLI's input as an owner death would; later owner writes stay buffered, not failed.
    end: (watcherLost = false) => {
      const alreadyEnded = endedByOrca || input.writableEnded
      endedByOrca = true
      if (watcherLost && !alreadyEnded) {
        atExit ??= 'watcher-lost'
      }
      input.unpipe(destination)
      if (destination && !destination.destroyed && !destination.writableEnded) {
        destination.end()
      }
      return atExit
    },
    onOutcome: (hasStatus) => {
      if (!hasStatus) {
        return atExit
      }
      if (atExit === undefined && destination && !input.writableEnded && !endedByOrca) {
        atExit =
          destination.destroyed || destination.errored || destination.writableEnded
            ? 'closed'
            : 'open'
      }
      release()
      return atExit
    }
  }
}
