import { randomBytes } from 'node:crypto'
import { encodePairingOffer, parsePairingCode } from '#shared/remote-runtime/pairing/pairing'
import type { PairingOffer } from '#shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { JoinLinkSummary } from '#shared/orchestration/worker-join/worker-join-contract'
import { workerTunnelEndpoint } from '#shared/remote-runtime/requests/remote-runtime-tunnel-dialer'
import {
  addEnvironmentFromPairingCode,
  removeEnvironment,
  resolveEnvironmentPairingOffer
} from '#shared/remote-runtime/host-store/runtime-environment-store'
import { WORKER_JOIN_ERROR_CODES as CODES } from '#shared/orchestration/worker-join/worker-join-methods'
import { writeHostSettings } from '../db/hosts/host-registry-store'
import {
  ensureHostLeases,
  leaseJoinedPoolPods,
  recheckHostLease
} from '../hosts/host-liveness-hooks'
import { checkJoinLink, releaseJoinLink, consumeJoinLink } from './join-link-store'
import {
  activeMemberByInstallation,
  insertJoinedWorker,
  isInstallationRetired,
  resumeJoinedWorker,
  forgetReplacedWorker
} from './joined-worker-store'
import { hashSecret, randomToken } from './worker-join-secrets'
import { retireReplacedMembers } from '../hosts/orphaned-joined-hosts'
import type { TunnelAdmission, TunnelAdmitter } from './coordinator-worker-tunnels'
import {
  poolSettings,
  rejoinOverfills,
  reserveSeat,
  type JoinHello,
  type JoinRuntime,
  type PoolSettings
} from './join-pool-seats'

/** The port in a tunnel endpoint is never dialed; it only keeps the URL well-formed. */
const TUNNEL_ENDPOINT_PORT = 6768

export function createJoinAdmitter(
  runtime: JoinRuntime,
  userDataPath: () => string,
  isConnected: (tunnelId: string) => boolean
): TunnelAdmitter {
  return async (hello, attach) => {
    if (hello.mode === 'resume') {
      const worker = resumeJoinedWorker(
        runtime.parts.orchestration.getOrchestrationDb(),
        hello.environmentId,
        hello.credential
      )
      if (!worker) {
        return { ok: false, code: CODES.linkInvalid }
      }
      // A recreated pod resumes under the same environment: its lease learns the new incarnation now.
      recheckHostLease(runtime, worker.environmentId)
      return { ok: true, tunnelId: worker.tunnelId, environmentId: worker.environmentId }
    }
    // A join only claims its installation id: it may replace a member that is gone, never a live one.
    const previous = activeMemberByInstallation(
      runtime.parts.orchestration.getOrchestrationDb(),
      hello.facts.installationId
    )
    if (previous && isConnected(previous.tunnelId)) {
      return { ok: false, code: CODES.installationActive }
    }
    return admitJoin(runtime, userDataPath(), hello, attach, isConnected)
  }
}

async function pinnedKeyOf(userDataPath: string, environmentId: string): Promise<string | null> {
  try {
    return (await resolveEnvironmentPairingOffer(userDataPath, environmentId)).publicKeyB64
  } catch {
    return null
  }
}

async function admitJoin(
  runtime: JoinRuntime,
  userDataPath: string,
  hello: JoinHello,
  attach: (tunnelId: string) => () => void,
  isConnected: (tunnelId: string) => boolean
): Promise<TunnelAdmission> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const check = checkJoinLink(db, hello.tokenId, hello.secret)
  if (!check.ok) {
    return { ok: false, code: check.code }
  }
  if (isInstallationRetired(db, hello.facts.installationId)) {
    return { ok: false, code: CODES.installationRetired }
  }
  const settings = poolSettings(runtime, check.link, hello, isConnected)
  if (typeof settings === 'string') {
    return { ok: false, code: settings }
  }
  try {
    const admission = await admitWithSettings(runtime, userDataPath, hello, attach, {
      link: check.link,
      settings,
      isConnected
    })
    if (!admission.ok) {
      settings.releasePodToken?.()
    }
    return admission
  } catch (error) {
    settings.releasePodToken?.()
    throw error
  }
}

async function admitWithSettings(
  runtime: JoinRuntime,
  userDataPath: string,
  hello: JoinHello,
  attach: (tunnelId: string) => () => void,
  {
    link,
    settings,
    isConnected
  }: {
    link: JoinLinkSummary
    settings: PoolSettings
    isConnected: (tunnelId: string) => boolean
  }
): Promise<TunnelAdmission> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const offer = parsePairingCode(hello.pairingCode)
  if (!offer || offer.scope === 'mobile') {
    return { ok: false, code: CODES.linkInvalid }
  }
  if (!consumeJoinLink(db, link.id)) {
    return { ok: false, code: CODES.linkUsed }
  }
  // Synchronous with the seat count above: no await in between.
  const releaseSeat = reserveSeat(settings.pool)
  try {
    return await pairJoin(runtime, userDataPath, hello, attach, {
      link,
      settings,
      offer,
      isConnected
    })
  } finally {
    releaseSeat()
  }
}

async function pairJoin(
  runtime: JoinRuntime,
  userDataPath: string,
  hello: JoinHello,
  attach: (tunnelId: string) => () => void,
  {
    link,
    settings,
    offer,
    isConnected
  }: {
    link: JoinLinkSummary
    settings: PoolSettings
    offer: PairingOffer
    isConnected: (tunnelId: string) => boolean
  }
): Promise<TunnelAdmission> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  // Lower-case hex: the id becomes a hostname label, which URLs lower-case.
  const tunnelId = randomBytes(12).toString('hex')
  const detach = attach(tunnelId)
  let environmentId: string | null = null
  try {
    const environment = await addEnvironmentFromPairingCode(userDataPath, {
      name: `${hello.facts.name.slice(0, 48)}-${tunnelId.slice(0, 4)}`,
      pairingCode: encodePairingOffer({
        ...offer,
        endpoint: workerTunnelEndpoint(tunnelId, TUNNEL_ENDPOINT_PORT)
      })
    })
    environmentId = environment.id
    // Proves the pairing answers through the tunnel and gives the pinned fingerprint.
    const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(environmentId)
    const previous = activeMemberByInstallation(db, hello.facts.installationId)
    // Only the same runtime (its pairing key, proven by the pairing above) takes its old place.
    const replaces =
      previous !== null &&
      (await pinnedKeyOf(userDataPath, previous.environmentId)) === offer.publicKeyB64
    // Hosts this join replaces: their rows go now, their host records once the join is in.
    const replaced: string[] = []
    if (replaces) {
      forgetReplacedWorker(db, previous.environmentId)
      replaced.push(previous.environmentId)
    } else if (settings.staleMember && !isConnected(settings.staleMember.tunnelId)) {
      // Still gone after pairing: its seat is this pod's. Forgotten, not retired, so a member wrongly
      // taken for gone may join again; its old server is found lost and its work resumes elsewhere.
      forgetReplacedWorker(db, settings.staleMember.environmentId)
      replaced.push(settings.staleMember.environmentId)
    }
    // A restarted manager starts on empty disk: its earlier rows and pairings go.
    for (const old of settings.manager?.replaces ?? []) {
      if (old !== previous?.environmentId && forgetReplacedWorker(db, old)) {
        replaced.push(old)
      }
    }
    if (!replaces && rejoinOverfills(db, settings)) {
      // A borrowed installation id gets no seat discount.
      throw new JoinRefusal(CODES.poolFull)
    }
    const credential = randomToken(32)
    insertJoinedWorker(db, {
      environmentId,
      tunnelId,
      name: hello.facts.name,
      installationId: hello.facts.installationId,
      machineKey: hello.facts.machineKey,
      pool: settings.pool,
      linkId: link.id,
      credentialHash: hashSecret(credential)
    })
    writeHostSettings(
      db,
      environmentId,
      {
        hostClass: settings.pool ? 'ephemeral' : 'server',
        accepts: settings.accepts,
        trust: settings.manager ? 'none' : link.trust,
        labels: settings.labels,
        maxWorkers: settings.maxWorkers
      },
      server.peerFingerprint
    )
    ensureHostLeases(runtime)
    leaseJoinedPoolPods(runtime)
    retireReplacedMembers(runtime, replaced)
    return { ok: true, tunnelId, environmentId, credential }
  } catch (error) {
    detach()
    releaseJoinLink(db, link.id)
    if (environmentId) {
      await removeEnvironment(userDataPath, environmentId).catch(() => undefined)
    }
    if (error instanceof JoinRefusal) {
      return { ok: false, code: error.code }
    }
    throw error
  }
}

class JoinRefusal extends Error {
  constructor(readonly code: string) {
    super(code)
  }
}
