// This computer takes asks from agents on a server it is paired to only when that server can send
// them: the server's status is read once per pairing (again when it turns verified), and each pull
// loop names itself on every pull of a session.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { RuntimeHostPart } from '../../../construction/runtime-host-part'
import type { RuntimeOrchestrationPart } from '../../runtime-orchestration-part'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { ORCHESTRATION_CLIENT_AGENT_ASKS_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { PeerMailClientAsksPull } from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { getPublishedHostDescriptor } from '../../../hosts/platform-probe/host-descriptor'
import { peerMailPairing, takesPeerMailFromHere } from '../peer-mail/peer-mail-delivery'
import type { OrchestrationWorkerServer } from '../environment-transport'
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
  /** Verified installation id the paired server reported in status.get. */
  serverInstallationId?: string
  /** True when the server is a teammate's shared agent host rather than an owner's paired server. */
  sharedHost?: true
  wire: z.infer<typeof PeerMailClientAsksPull>
}

type Runtime = {
  parts: {
    host: Pick<RuntimeHostPart, 'getRuntimeId' | 'readMachineName'>
    orchestration: Pick<
      RuntimeOrchestrationPart,
      'resolveOrchestrationWorkerServer' | 'callOrchestrationWorkerServer'
    >
  }
}

/** What the server said it can do under one pairing: null when it can't send asks. */
export type ServerAsksSupport = { serverInstallationId: string } | null

const MAX_BACKGROUND_SUPPORT_PROBES = 4

type SupportRead = {
  pairing: string
  read: Promise<ServerAsksSupport>
  value?: ServerAsksSupport
  /** The platform its status named, for its Settings row. */
  platform?: string
  /** Starts the read now; set only while it waits in the background queue. */
  promote?: () => void
}

type RuntimeSupportState = {
  reads: Map<string, SupportRead>
  activeBackground: number
  queue: (() => void)[]
}

const pairingKey = (server: OrchestrationWorkerServer): string =>
  `${server.pairingRevision ?? ''}\0${peerMailPairing(server)}`

// Per runtime, per server: shared by the announce step and every loop, so neither reads it again.
const supportByRuntime = new WeakMap<object, RuntimeSupportState>()

/** Queues a background read; one started by `promote` holds no slot, so it never delays the others. */
function queueSupportProbe(
  state: RuntimeSupportState,
  run: () => Promise<ServerAsksSupport>,
  onDequeued: () => void
): Pick<SupportRead, 'read' | 'promote'> {
  const { promise, resolve } = Promise.withResolvers<ServerAsksSupport>()
  const startInSlot = () => {
    state.activeBackground += 1
    const read = run()
    resolve(read)
    const release = () => {
      state.activeBackground -= 1
      state.queue.shift()?.()
    }
    read.then(release, release)
  }
  if (state.activeBackground < MAX_BACKGROUND_SUPPORT_PROBES) {
    startInSlot()
    return { read: promise }
  }
  const queued = () => {
    onDequeued()
    startInSlot()
  }
  state.queue.push(queued)
  return {
    read: promise,
    promote: () => {
      state.queue.splice(state.queue.indexOf(queued), 1)
      onDequeued()
      resolve(run())
    }
  }
}

/** The server's answer as read already under its current pairing; undefined when not read yet. */
export function knownServerAsksSupport(
  runtime: Runtime,
  server: OrchestrationWorkerServer
): ServerAsksSupport | undefined {
  const known = supportByRuntime.get(runtime)?.reads.get(server.environmentId)
  return known && known.pairing === pairingKey(server) ? known.value : undefined
}

/** The platform the server's status named under its current pairing; null when not read yet. */
export function knownServerPlatform(
  runtime: Runtime,
  server: OrchestrationWorkerServer
): string | null {
  const known = supportByRuntime.get(runtime)?.reads.get(server.environmentId)
  return (known && known.pairing === pairingKey(server) && known.platform) || null
}

/** Reads the server's status, or shares the read under way; a failed read is not kept. Background
 *  reads take turns; `immediate` is for a caller that waits, so slow servers never hold it back. */
export function readServerAsksSupport(
  runtime: Runtime,
  server: OrchestrationWorkerServer,
  options: { fresh?: boolean; immediate?: boolean } = {}
): Promise<ServerAsksSupport> {
  const state = supportByRuntime.get(runtime) ?? {
    reads: new Map(),
    activeBackground: 0,
    queue: []
  }
  supportByRuntime.set(runtime, state)
  const key = pairingKey(server)
  const current = state.reads.get(server.environmentId)
  if (current && current.pairing === key && (!options.fresh || current.promote)) {
    if (options.immediate) {
      current.promote?.()
    }
    return current.read
  }
  const run = () =>
    statusSupport(runtime, server, (platform) => {
      entry.platform = platform
    })
  const entry: SupportRead = {
    pairing: key,
    ...(options.immediate
      ? { read: run() }
      : queueSupportProbe(state, run, () => {
          entry.promote = undefined
        }))
  }
  state.reads.set(server.environmentId, entry)
  entry.read.then(
    (value) => {
      entry.value = value
    },
    () => {
      if (state.reads.get(server.environmentId) === entry) {
        state.reads.delete(server.environmentId)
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
    await runtime.parts.orchestration.callOrchestrationWorkerServer(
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
  const installationId = getPublishedHostDescriptor(
    runtime.parts.host.getRuntimeId()
  )?.installationId
  if (!installationId) {
    return null
  }
  const server =
    options.server ??
    (await runtime.parts.orchestration.resolveOrchestrationWorkerServer(environmentId))
  const support = await readServerAsksSupport(runtime, server, {
    fresh: options.fresh,
    immediate: true
  })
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
    serverInstallationId: support.serverInstallationId,
    ...(server.sharedHost ? { sharedHost: true as const } : {}),
    wire: {
      session: randomUUID(),
      installationId,
      name: runtime.parts.host.readMachineName(),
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
export function removedServerRoutes(
  db: OrchestrationDb,
  asks: PairedServerAsks,
  pairedEnvironments: ReadonlySet<string>
): string[] {
  return serverRouteEnvironments(db, asks.serverKey).filter(
    (environmentId) => !pairedEnvironments.has(environmentId)
  )
}
