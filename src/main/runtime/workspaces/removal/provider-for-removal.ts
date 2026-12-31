import { onHostShutdown } from '../../../host/host-shutdown-state'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'

type RemovalRuntime = { parts: { ptyHost?: Partial<Pick<PtyHost, 'ptyController'>> } }

/** Waits out a terminal service start, whose terminals no list shows yet. Pass false for another host's workspace. */
export async function providerForRemoval<T>(
  runtime: RemovalRuntime | false,
  readProvider: () => T
): Promise<T> {
  const startup = runtime && runtime.parts.ptyHost?.ptyController?.awaitLocalPtyProviderStartup?.()
  if (startup) {
    const quit = Promise.withResolvers<'quit'>()
    const stopListening = onHostShutdown(() => quit.resolve('quit'))
    // A failed start leaves the provider that is already there.
    const settled = Promise.race([startup, quit.promise]).catch(() => {})
    if ((await settled.finally(stopListening)) === 'quit') {
      throw new Error('Terminal startup canceled: Orca is shutting down')
    }
  }
  return readProvider()
}
