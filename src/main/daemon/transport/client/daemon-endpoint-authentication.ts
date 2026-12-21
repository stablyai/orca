import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { sendDaemonHello } from './daemon-client-hello-handshake'
import { connectDaemonSocket } from './daemon-client-socket-connect'

const VERIFY_TIMEOUT_MS = 3_000

/** A fresh control-only hello verifies the listener without arming idle retirement on disconnect. */
export async function authenticateDaemonEndpoint(endpoint: {
  socketPath: string
  tokenPath: string
  protocolVersion: number
}): Promise<DaemonEndpointIdentity | null> {
  const token = (await readFile(endpoint.tokenPath, 'utf8')).trim()
  if (!token) {
    return null
  }
  const deadline = performance.now() + VERIFY_TIMEOUT_MS
  const socket = await connectDaemonSocket(endpoint.socketPath, VERIFY_TIMEOUT_MS)
  try {
    const { identity } = await sendDaemonHello({
      socket,
      token,
      role: 'control',
      timeoutMs: Math.max(1, deadline - performance.now()),
      protocolVersion: endpoint.protocolVersion,
      clientId: randomUUID()
    })
    return identity
  } finally {
    socket.destroy()
  }
}
