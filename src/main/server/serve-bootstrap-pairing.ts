import { readFile } from 'node:fs/promises'
import {
  parseBootstrapPairingLink,
  type BootstrapPairing
} from '../../shared/remote-runtime/pairing/bootstrap-pairing-link'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import {
  answerBootstrapPairing,
  BOOTSTRAP_MARKER_FILE,
  bootstrapAdoption,
  bootstrapDeviceEntry,
  mustRetireAnsweredBootstrap,
  readBootstrapMarker,
  writeBootstrapMarker,
  type BootstrapMarker
} from '../runtime/rpc/server/pairing/bootstrap-pairing'
import { setBootstrapPairingResponder } from '../runtime/rpc/transports/websocket/bootstrap-pairing-endpoint'
import { HA_HANDOVER_FILE_ENV, waitForHandover } from './serve-bootstrap-handover'

/** File holding a bootstrap pairing link (a mounted Kubernetes Secret); unset = none. */
export const BOOTSTRAP_PAIRING_FILE_ENV = 'ORCA_PAIRING_BOOTSTRAP_FILE'

type BootstrapRpc = Pick<OrcaRuntimeRpcServer, 'getDeviceRegistry' | 'getE2EEPublicKey'>
type Registry = NonNullable<ReturnType<BootstrapRpc['getDeviceRegistry']>>

async function readLink(file: string): Promise<BootstrapPairing | null> {
  try {
    const pairing = parseBootstrapPairingLink(await readFile(file, 'utf8'))
    if (!pairing) {
      console.warn(`[serve] Bootstrap pairing skipped: ${file} holds no bootstrap pairing link.`)
    }
    return pairing
  } catch (error) {
    console.warn(`[serve] Bootstrap pairing skipped: cannot read ${file} (${String(error)}).`)
    return null
  }
}

/** Adopts the link on first start (or retires one an earlier HA term answered); false = never answer. */
async function adopt(
  home: string,
  registry: Registry,
  pairing: BootstrapPairing,
  ha: boolean,
  now: number
): Promise<{ marker: BootstrapMarker } | null> {
  let marker = await readBootstrapMarker(home)
  const adoption = bootstrapAdoption(marker, pairing.deviceId)
  if (adoption === 'refused') {
    // Only the first start's link counts: a link set later (an upgrade) never adds a pairing.
    console.warn(
      '[serve] Bootstrap pairing skipped: this server already started with another link.'
    )
    return null
  }
  if (adoption === 'new') {
    if (pairing.expiresAt <= now) {
      console.warn('[serve] Bootstrap pairing skipped: the link expired before first start.')
    } else {
      registry.adoptBootstrapDevice(bootstrapDeviceEntry(pairing, now))
    }
    marker = { ...marker, adopted: new Set([...marker.adopted, pairing.deviceId]) }
    await writeBootstrapMarker(home, marker)
  }
  if (ha && mustRetireAnsweredBootstrap(marker, registry.getDevice(pairing.deviceId))) {
    registry.removeDevice(pairing.deviceId)
    marker = { ...marker, retired: new Set([...marker.retired, pairing.deviceId]) }
    await writeBootstrapMarker(home, marker)
    console.warn(
      '[serve] Bootstrap pairing retired: an earlier term handed out its key and its use may be lost. Install with a new link to pair.'
    )
    return null
  }
  return { marker }
}

/**
 * A server installed with a pre-minted pairing link accepts exactly that one pairing: the link's id
 * and token become a single-use ticket on first start (never again once used, revoked or expired),
 * and the bootstrap path answers with this server's key until a client signs in with it. The
 * answered mark is stored (and in HA handed over) before the key goes out.
 */
export async function startServeBootstrapPairing(
  rpc: BootstrapRpc,
  userDataPath: string | null,
  env: NodeJS.ProcessEnv = process.env,
  now: () => number = Date.now,
  handoverWaitMs = 3_000
): Promise<void> {
  setBootstrapPairingResponder(null)
  const file = env[BOOTSTRAP_PAIRING_FILE_ENV]?.trim()
  if (!file) {
    return
  }
  const home = userDataPath || env.ORCA_USER_DATA_PATH?.trim() || null
  const registry = rpc.getDeviceRegistry()
  if (!home || !registry) {
    console.warn('[serve] Bootstrap pairing skipped: no user data directory or device registry.')
    return
  }
  const pairing = await readLink(file)
  if (!pairing) {
    return
  }
  const handoverFile = env[HA_HANDOVER_FILE_ENV]?.trim() || null
  const adopted = await adopt(home, registry, pairing, handoverFile !== null, now())
  if (!adopted) {
    return
  }
  let marker = adopted.marker
  setBootstrapPairingResponder(async (deviceId) => {
    const answer =
      deviceId === pairing.deviceId
        ? answerBootstrapPairing(
            registry.getDevice(deviceId),
            pairing.token,
            rpc.getE2EEPublicKey(),
            now()
          )
        : null
    if (!answer) {
      return null
    }
    marker = { ...marker, answered: new Set([...marker.answered, deviceId]) }
    const written = await writeBootstrapMarker(home, marker)
    if (
      handoverFile &&
      !(await waitForHandover(handoverFile, BOOTSTRAP_MARKER_FILE, written, handoverWaitMs))
    ) {
      // Not yet in the hand-over: answering now could let a failover offer the link again.
      return null
    }
    return answer
  })
}
