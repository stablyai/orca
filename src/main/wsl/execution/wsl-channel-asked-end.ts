import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'

const askedEnds = new WeakMap<RemoteCommandChannel, () => boolean>()

/**
 * Whether the desktop asked a wsl.exe channel to end (closed it, ended its stdin, or aborted it)
 * before it first showed its death: its output ended, or it exited. Latched then, because the
 * listener's teardown (output end, socket end, the client's close) closes the channel before the
 * exit arrives, so a terminate-killed channel would otherwise read as one the desktop closed.
 * One latch per channel, however many observers ask.
 */
export function trackWslChannelAskedEnd(channel: RemoteCommandChannel): () => boolean {
  const known = askedEnds.get(channel)
  if (known) {
    return known
  }
  let asked = false
  let askedAtDeath: boolean | null = null
  const close = channel.close.bind(channel)
  channel.close = () => {
    asked = true
    close()
  }
  // Our own destroy (an operation abort) asks for the end; a failed write's destroy does not.
  const destroy = channel.destroy.bind(channel)
  channel.destroy = (error?: Error) => {
    asked ||= error === undefined || error.name === 'AbortError'
    return destroy(error)
  }
  const latch = (): boolean => (askedAtDeath ??= asked || channel.writableEnded)
  channel.once('end', latch)
  channel.once('exit', latch)
  askedEnds.set(channel, latch)
  return latch
}
