import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { onHostShutdown } from '../../../host/host-shutdown-state'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'

type RemovalRuntime = { parts: { ptyHost?: Partial<Pick<PtyHost, 'ptyController'>> } }

/** Waits out a start of this computer's terminal service, whose terminals no list shows yet.
 * Call before checking what to remove. Never rejects: a failed start or a quit goes on with the provider there is. */
export async function settleTerminalServiceStart(
  runtime: RemovalRuntime,
  hostId?: string | null
): Promise<void> {
  const host = parseExecutionHostId(hostId)
  if (host && host.kind !== 'local') {
    return
  }
  const quit = Promise.withResolvers<void>()
  const stopListening = onHostShutdown(quit.resolve)
  const startup = runtime.parts.ptyHost?.ptyController?.awaitLocalPtyProviderStartup?.()
  await Promise.race([startup, quit.promise])
    .catch(() => {})
    .finally(stopListening)
}
