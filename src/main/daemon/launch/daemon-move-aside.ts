import { readFile } from 'node:fs/promises'
import {
  CHATS_ASIDE_PROTOCOL_VERSIONS,
  PROTOCOL_VERSION
} from '../protocol/daemon-protocol-version'
import type { RebindEndpointResult } from '../protocol/daemon-handover-protocol'
import { DaemonClient } from '../transport/client/daemon-client'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../endpoint/publication/daemon-endpoint-probe'
import { classifyDaemonGeneration } from './daemon-generation-liveness'
import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import type { AsideChatDaemon, NotMovedAsideReason } from './daemon-spawner-types'
import { errorMessage } from '#shared/errors/error-message'
import { isFileMissing } from '#shared/errors/errno-code'

const CONNECT_TIMEOUT_MS = 3_000
const REBIND_TIMEOUT_MS = 5_000

type MoveAsideResult =
  | { aside: AsideChatDaemon; reason?: undefined }
  | { aside: null; reason: NotMovedAsideReason }

const endpointAt = (runtimeDir: string, protocolVersion: number) => ({
  protocolVersion,
  socketPath: getDaemonSocketPath(runtimeDir, protocolVersion),
  tokenPath: getDaemonTokenPath(runtimeDir, protocolVersion),
  pidPath: getDaemonPidPath(runtimeDir, protocolVersion)
})

/** Clears a proven-dead daemon's pid record, which would refuse the next one; unclear answers count as taken. */
async function claimFreeAddress(runtimeDir: string, protocolVersion: number): Promise<boolean> {
  const { socketPath, pidPath } = endpointAt(runtimeDir, protocolVersion)
  const observed = await readFile(pidPath, 'utf8').catch((error: unknown) => {
    if (isFileMissing(error)) {
      return null
    }
    throw error
  })
  if (
    !endpointIsProvenDead(await probeSocketConnect(socketPath)) ||
    (await classifyDaemonGeneration(runtimeDir, protocolVersion)) !== 'exited'
  ) {
    return false
  }
  // Another start may have published here since; only the record judged above may go.
  return (
    observed === null || claimAndUnlinkDaemonPidFile(pidPath, (contents) => contents === observed)
  )
}

async function findFreeAddress(runtimeDir: string): Promise<number | null> {
  for (const protocolVersion of CHATS_ASIDE_PROTOCOL_VERSIONS) {
    if (await claimFreeAddress(runtimeDir, protocolVersion).catch(() => false)) {
      return protocolVersion
    }
  }
  return null
}

/**
 * Frees the current address by moving a daemon that hosts chats to a free one below it. The successor
 * then starts normally, and the older-daemon scan takes the terminals over and keeps the chats; an app
 * that dies in between leaves a daemon the next start finds the same way.
 */
export async function moveChatDaemonAside(
  runtimeDir: string,
  incumbent: Pick<DaemonClient, 'request' | 'disconnect' | 'getDaemonIdentity'>,
  /** On macOS the successor needs a launchd slot beside the moved daemon's. */
  hasLaunchSlot?: () => Promise<boolean>
): Promise<MoveAsideResult> {
  const launchNonce = incumbent.getDaemonIdentity()?.launchNonce
  if (!launchNonce) {
    return { aside: null, reason: 'not_moved' }
  }
  if (hasLaunchSlot && !(await hasLaunchSlot())) {
    console.warn('[daemon] No free macOS launch slot for a successor; the running daemon stays')
    return { aside: null, reason: 'no_launch_slot' }
  }
  const protocolVersion = await findFreeAddress(runtimeDir)
  if (protocolVersion === null) {
    console.warn('[daemon] No free address to move a daemon with chats to')
    return { aside: null, reason: 'no_free_address' }
  }
  const aside = { protocolVersion, launchNonce }
  try {
    const reply = await incumbent.request<RebindEndpointResult>(
      'rebindEndpoint',
      endpointAt(runtimeDir, protocolVersion),
      REBIND_TIMEOUT_MS
    )
    return reply.rebound ? { aside } : { aside: null, reason: 'not_moved' }
  } catch (error) {
    console.warn('[daemon] Could not move the daemon with chats aside:', errorMessage(error))
    // A lost reply may follow a completed move, which must be undone before anything else starts.
    incumbent.disconnect()
    await moveChatDaemonBack(runtimeDir, aside)
    return { aside: null, reason: 'not_moved' }
  }
}

/** Returns a moved daemon to the current address when its successor could not start. */
export async function moveChatDaemonBack(
  runtimeDir: string,
  { protocolVersion, launchNonce }: AsideChatDaemon
): Promise<void> {
  const client = new DaemonClient(endpointAt(runtimeDir, protocolVersion))
  try {
    await client.ensureConnectedWithin(CONNECT_TIMEOUT_MS)
    const identity = client.getDaemonIdentity()
    if (identity?.launchNonce === launchNonce && !identity.retainedForChats) {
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

/**
 * Moves a v77 daemon with chats to v76, the one other address it accepts, so that an Orca downgraded
 * to v77 can start its own there. Returns where it is; refused or unclear, it is used where it was.
 */
export async function vacateV77Address(
  runtimeDir: string,
  found: ReturnType<typeof endpointAt>
): Promise<ReturnType<typeof endpointAt>> {
  if (
    found.protocolVersion !== 77 ||
    !(await claimFreeAddress(runtimeDir, 76).catch(() => false))
  ) {
    return found
  }
  const aside = endpointAt(runtimeDir, 76)
  const [client, moved] = [new DaemonClient(found), new DaemonClient(aside)]
  try {
    await client.ensureConnectedWithin(CONNECT_TIMEOUT_MS)
    const launchNonce = client.getDaemonIdentity()?.launchNonce
    const reply = await client
      .request<RebindEndpointResult>('rebindEndpoint', aside, REBIND_TIMEOUT_MS)
      .catch(() => null)
    if (reply) {
      return reply.rebound ? aside : found
    }
    // A lost reply may follow a completed move, so ask at the new address.
    await moved.ensureConnectedWithin(CONNECT_TIMEOUT_MS)
    return launchNonce && moved.getDaemonIdentity()?.launchNonce === launchNonce ? aside : found
  } catch {
    return found
  } finally {
    client.disconnect()
    moved.disconnect()
  }
}
