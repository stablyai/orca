// This computer takes asks from agents on a server it is paired to only when that server can send
// them: the server's status is read once per pairing (again when it turns verified), and each pull
// loop names itself on every pull of a session.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { ORCHESTRATION_CLIENT_AGENT_ASKS_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { PeerMailClientAsksPull } from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { getPublishedHostDescriptor } from '../../../hosts/platform-probe/host-descriptor'
import { peerMailPairing, takesPeerMailFromHere } from '../peer-mail/peer-mail-delivery'
import type {
  OrchestrationEnvironmentTransport,
  OrchestrationWorkerServer
} from '../environment-transport'
import {
  getAnnouncedPairing,
  recordAnnouncedPairing,
  serverRouteEnvironments
} from '../../db/federation/paired-server-asks-store'
import { pairedServerLabel } from './paired-server-display-name'

const STATUS_TIMEOUT_MS = 15_000

const ServerStatus = lazyZodSchema(() =>
  z.object({
    capabilities: z.array(z.string()).optional(),
    hostPlatform: z.string().optional(),
    hostDescriptor: z.looseObject({ installationId: z.string() }).nullish()
  })
)

export type PairedServerAsks = {
  environmentId: string
  serverName: string
  /** The server's host key fingerprint: what this computer keeps its choices about it by. Its
   *  installation id is self-reported, so another server could claim it. */
  serverKey: string
  /** The credential this computer is paired to the server with now. */
  pairing: string
  wire: z.infer<typeof PeerMailClientAsksPull>
}

type Runtime = Pick<
  OrcaRuntimeService,
  | 'getRuntimeId'
  | 'readMachineName'
  | 'resolveOrchestrationWorkerServer'
  | 'callOrchestrationWorkerServer'
>

/** What the server said it can do under one pairing: null when it can't send asks. */
export type ServerAsksSupport = { serverInstallationId: string } | null

type SupportRead = {
  pairing: string
  read: Promise<ServerAsksSupport>
  value?: ServerAsksSupport
  /** The platform its status named, for its Settings row. */
  platform?: string
}

const pairingKey = (server: OrchestrationWorkerServer): string =>
  `${server.pairingRevision ?? ''}\0${peerMailPairing(server)}`

// Per runtime, per server: shared by the announce step and every loop, so neither reads it again.
const supportByRuntime = new WeakMap<object, Map<string, SupportRead>>()

/** The server's answer as read already under its current pairing; undefined when not read yet. */
export function knownServerAsksSupport(
  runtime: Runtime,
  server: OrchestrationWorkerServer
): ServerAsksSupport | undefined {
  const known = supportByRuntime.get(runtime)?.get(server.environmentId)
  return known && known.pairing === pairingKey(server) ? known.value : undefined
}

/** The platform the server's status named under its current pairing; null when not read yet. */
export function knownServerPlatform(
  runtime: Runtime,
  server: OrchestrationWorkerServer
): string | null {
  const known = supportByRuntime.get(runtime)?.get(server.environmentId)
  return (known && known.pairing === pairingKey(server) && known.platform) || null
}

/** Reads the server's status, or shares the read under way; a failed read is not kept. */
export function readServerAsksSupport(
  runtime: Runtime,
  server: OrchestrationWorkerServer,
  options: { fresh?: boolean } = {}
): Promise<ServerAsksSupport> {
  const known = supportByRuntime.get(runtime) ?? new Map<string, SupportRead>()
  supportByRuntime.set(runtime, known)
  const current = known.get(server.environmentId)
  if (current && current.pairing === pairingKey(server) && !options.fresh) {
    return current.read
  }
  const entry: SupportRead = {
    pairing: pairingKey(server),
    // Called after the status read resolves, so `entry` is set by then.
    read: statusSupport(runtime, server, (platform) => {
      entry.platform = platform
    })
  }
  known.set(server.environmentId, entry)
  entry.read.then(
    (value) => {
      entry.value = value
    },
    () => {
      if (known.get(server.environmentId) === entry) {
        known.delete(server.environmentId)
      }
    }
  )
  return entry.read
}

async function statusSupport(
  runtime: Runtime,
  server: OrchestrationWorkerServer,
  onPlatform: (platform: string) => void
): Promise<ServerAsksSupport> {
  const status = ServerStatus.safeParse(
    await runtime.callOrchestrationWorkerServer(
      server.environmentId,
      'status.get',
      undefined,
      STATUS_TIMEOUT_MS,
      undefined,
      { expectedEnvironmentPairingRevision: server.pairingRevision }
    )
  )
  if (status.success && status.data.hostPlatform) {
    onPlatform(status.data.hostPlatform)
  }
  const serverInstallationId = status.success ? status.data.hostDescriptor?.installationId : null
  return serverInstallationId &&
    status.data?.capabilities?.includes(ORCHESTRATION_CLIENT_AGENT_ASKS_RUNTIME_CAPABILITY) &&
    takesPeerMailFromHere(server, status.data.capabilities)
    ? { serverInstallationId }
    : null
}

/** What a pull loop names itself with on this server; null when the server can't send asks, or this
 *  computer or the server has no installation id yet (unverified), so the loop pulls as before.
 *  Rejects when the server's status can't be read now. */
export async function pairedServerAsksFor(
  runtime: Runtime,
  db: OrchestrationDb,
  environmentId: string,
  options: { fresh?: boolean; server?: OrchestrationWorkerServer } = {}
): Promise<PairedServerAsks | null> {
  const installationId = getPublishedHostDescriptor(runtime.getRuntimeId())?.installationId
  if (!installationId) {
    return null
  }
  const server = options.server ?? (await runtime.resolveOrchestrationWorkerServer(environmentId))
  const support = await readServerAsksSupport(runtime, server, options)
  if (!support) {
    return null
  }
  const serverKey = server.peerFingerprint
  const pairing = peerMailPairing(server)
  const announced = getAnnouncedPairing(db, serverKey)
  // Named once a later pairing replaced it, so the server ends only that pairing's mail.
  const previousPairing =
    announced && announced.pairingFingerprint !== pairing
      ? announced.serverSeenFingerprint
      : undefined
  return {
    environmentId,
    serverName: pairedServerLabel(server).name,
    serverKey,
    pairing,
    wire: {
      session: randomUUID(),
      installationId,
      name: runtime.readMachineName(),
      ...(previousPairing ? { previousPairing } : {})
    }
  }
}

/** Whether this pairing has yet to be announced, so its loop pulls once with nothing else to do. */
export function owesAnnouncement(db: OrchestrationDb, asks: PairedServerAsks): boolean {
  return getAnnouncedPairing(db, asks.serverKey)?.pairingFingerprint !== asks.pairing
}

/** The server answered under this pairing: it is announced, and the one it replaced is ended. */
export function noteAnnounced(db: OrchestrationDb, asks: PairedServerAsks, seenAs: string): void {
  recordAnnouncedPairing(db, asks.serverKey, {
    environmentId: asks.environmentId,
    pairingFingerprint: asks.pairing,
    serverSeenFingerprint: seenAs
  })
  delete asks.wire.previousPairing
}

/** The pairings this server's rows are kept under that are no longer paired: removed while this
 *  computer couldn't settle them (offline, by the CLI, or on an older build). Their rows are retired,
 *  never carried to the pairing the server answers under now, so a re-pair starts off. */
export async function pairedEnvironments(
  transport: OrchestrationEnvironmentTransport | null
): Promise<ReadonlySet<string> | null> {
  const listed = await transport?.list?.().catch(() => undefined)
  return listed ? new Set(listed.map((entry) => entry.environmentId)) : null
}

export async function removedServerRoutes(
  db: OrchestrationDb,
  asks: PairedServerAsks,
  pairedEnvironments: ReadonlySet<string>,
  transport?: OrchestrationEnvironmentTransport | null
): Promise<string[]> {
  const candidates = serverRouteEnvironments(db, asks.serverKey).filter(
    (environmentId) => !pairedEnvironments.has(environmentId)
  )
  if (!transport?.hasEnvironment || candidates.length === 0) {
    return candidates
  }
  const removed: string[] = []
  for (const environmentId of candidates) {
    // A hidden share is absent from `transport.list()`, yet still present here.
    const present = await Promise.resolve()
      .then(() => transport.hasEnvironment!(environmentId))
      .catch(() => true)
    if (!present) {
      removed.push(environmentId)
    }
  }
  return removed
}
