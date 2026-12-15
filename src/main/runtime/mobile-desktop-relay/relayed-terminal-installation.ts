import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { RemoteRuntimePassthroughSocket } from '../../../shared/remote-runtime/remote-runtime-passthrough-socket'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { RelayedPhoneReplies } from './relayed-phone-replies'

const installationStatus = lazyZodSchema(() =>
  z.object({
    ok: z.literal(true),
    result: z.object({ hostDescriptor: z.object({ installationId: z.string() }) })
  })
)

export function verifyRelayedTerminalInstallation(
  outgoing: string,
  socket: RemoteRuntimePassthroughSocket,
  replies: RelayedPhoneReplies,
  timeoutMs: number,
  signal: AbortSignal
): Promise<string> | undefined {
  const frame: unknown = JSON.parse(outgoing)
  if (!frame || typeof frame !== 'object' || !('expectedRelayInstallationId' in frame)) {
    return
  }
  const { expectedRelayInstallationId, ...forwarded } = frame
  if (typeof expectedRelayInstallationId !== 'string' || !expectedRelayInstallationId.trim()) {
    throw new Error('Missing terminal destination identity.')
  }
  // The catalog may already describe a different pairing than this open socket.
  const id = `relay-terminal-installation:${randomUUID()}`
  return replies
    .request(id, () => socket.send(JSON.stringify({ id, method: 'status.get' })), timeoutMs, signal)
    .then((reply) => {
      const status = installationStatus.safeParse(reply)
      if (
        !status.success ||
        status.data.result.hostDescriptor.installationId !== expectedRelayInstallationId
      ) {
        throw new Error('Unable to confirm the executing Orca server.')
      }
      return JSON.stringify(forwarded)
    })
}
