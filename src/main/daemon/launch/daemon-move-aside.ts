import { rm } from 'node:fs/promises'
import { CHATS_ASIDE_PROTOCOL_VERSION, PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import type { RebindEndpointResult } from '../protocol/daemon-handover-protocol'
import { DaemonClient } from '../transport/client/daemon-client'
import { probeDaemonSocket } from './daemon-launch-paths'
import { classifyDaemonGeneration } from './daemon-generation-liveness'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import { errorMessage } from '#shared/errors/error-message'

const CONNECT_TIMEOUT_MS = 3_000
const REBIND_TIMEOUT_MS = 5_000

const endpointAt = (runtimeDir: string, protocolVersion: number) => ({
  protocolVersion,
  socketPath: getDaemonSocketPath(runtimeDir, protocolVersion),
  tokenPath: getDaemonTokenPath(runtimeDir, protocolVersion),
  pidPath: getDaemonPidPath(runtimeDir, protocolVersion)
})

/**
 * Frees the current address by moving a daemon that hosts chats to the one below it. The successor
 * then starts normally, and the older-daemon scan takes the terminals over and keeps the chats; an app
 * that dies in between leaves a daemon the next start finds the same way.
 */
export async function moveChatDaemonAside(
  runtimeDir: string,
  incumbent: Pick<DaemonClient, 'request' | 'disconnect'>
): Promise<boolean> {
  try {
    const aside = endpointAt(runtimeDir, CHATS_ASIDE_PROTOCOL_VERSION)
    // An earlier one still finishing its chats keeps the address.
    if (
      (await probeDaemonSocket(aside.socketPath)) ||
      (await classifyDaemonGeneration(runtimeDir, CHATS_ASIDE_PROTOCOL_VERSION)) !== 'exited'
    ) {
      return false
    }
    await Promise.all([aside.pidPath, aside.tokenPath].map((path) => rm(path, { force: true })))
    const reply = await incumbent.request<RebindEndpointResult>(
      'rebindEndpoint',
      aside,
      REBIND_TIMEOUT_MS
    )
    return reply.rebound
  } catch (error) {
    console.warn('[daemon] Could not move the daemon with chats aside:', errorMessage(error))
    // A lost reply may follow a completed move, which must be undone before anything else starts.
    incumbent.disconnect()
    await moveChatDaemonBack(runtimeDir)
    return false
  }
}

/** Returns a moved daemon to the current address when its successor could not start. */
export async function moveChatDaemonBack(runtimeDir: string): Promise<void> {
  const client = new DaemonClient(endpointAt(runtimeDir, CHATS_ASIDE_PROTOCOL_VERSION))
  try {
    await client.ensureConnectedWithin(CONNECT_TIMEOUT_MS)
    if (!client.getDaemonIdentity()?.retainedForChats) {
      await client.request(
        'rebindEndpoint',
        endpointAt(runtimeDir, PROTOCOL_VERSION),
        REBIND_TIMEOUT_MS
      )
    }
  } catch {
    // Nothing is there, or it stays where the next start finds it.
  } finally {
    client.disconnect()
  }
}
