// Module-level 60s TTL cache, in-flight coalescing, and pure async discovery for cross-host `@`
// bot mentions (`status.get` + `pairedServerAsks.servers` + `bots.roster`).
import { sha256 } from '@noble/hashes/sha256'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import {
  hostsPairedToServer,
  pairedServerKeyOf,
  type PairedServerHostRead
} from '../../../src/shared/bots/paired-server-host-match'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { HostCatalogEntry } from '../host-catalog/host-profile'
import { decodeHostStatusReply, readHostStatusReply } from '../query/host-status-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { pairedServerAsksServersRead } from './host-bots-operations'
import { hostBotsKey } from './host-bots-read'

const PAIRING_TTL_MS = 60_000

export type PairingCacheEntry = {
  read: PairedServerHostRead
  machineName: string | null
  at: number
  epoch: string
  hasUnknownSupport: boolean
}

export type ResolvedClientHost = {
  hostKey: string
  installationId: string
  label: string
  offline: boolean
}

type InFlightRead = { epoch: string; promise: Promise<PairingCacheEntry | null> }
type CandidateHost = { client: RpcClient; label: string; offline: boolean; pairedId?: string }

const pairingCache = new Map<string, PairingCacheEntry>()
const pairingInFlight = new Map<string, InFlightRead>()

/** Clears the module-level pairing cache between unit tests. */
export function resetMobilePairedServerMentionsCacheForTests(): void {
  pairingCache.clear()
  pairingInFlight.clear()
}

/** Full SHA-256 base64url of a host's base64 public key, matching `fingerprintOrchestrationPeer`. */
export function fingerprintPublicKeyB64(publicKeyB64: string): string | null {
  if (!publicKeyB64) {
    return null
  }
  try {
    const binary = atob(publicKeyB64)
    if (binary.length === 0) {
      return null
    }
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    const digest = sha256(bytes)
    let out = ''
    for (const byte of digest) {
      out += String.fromCharCode(byte)
    }
    return btoa(out).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  } catch {
    return null
  }
}

const clientEpoch = (client: RpcClient): string =>
  `${client.getGeneration?.() ?? 0}:${client.getLastConnectedAt?.() ?? 0}`

function labelForHost(
  hostId: string,
  catalogEntry: HostCatalogEntry | undefined,
  machineName: string | null
): string {
  return (
    catalogEntry?.personalName ||
    catalogEntry?.lastKnownMachineName ||
    machineName ||
    catalogEntry?.name ||
    hostId
  )
}

export async function readHostPairing(
  cacheKey: string,
  client: RpcClient
): Promise<PairingCacheEntry | null> {
  if (client.getState() !== 'connected') {
    return pairingCache.get(cacheKey) ?? null
  }
  const epoch = clientEpoch(client)
  const cached = pairingCache.get(cacheKey)
  if (
    cached &&
    cached.epoch === epoch &&
    !cached.hasUnknownSupport &&
    Date.now() - cached.at < PAIRING_TTL_MS
  ) {
    return cached
  }
  const activeFlight = pairingInFlight.get(cacheKey)
  if (activeFlight && activeFlight.epoch === epoch) {
    return activeFlight.promise
  }

  const promise = (async (): Promise<PairingCacheEntry | null> => {
    const [statusHalf, serversHalf] = await Promise.allSettled([
      readHostStatusReply(client).then((reply) => {
        const status = decodeHostStatusReply(reply)?.status ?? null
        return {
          installationId: status?.hostDescriptor?.installationId ?? null,
          machineName: status?.machineName ?? null
        }
      }),
      pairedServerAsksServersRead.request(client).then((reply) => {
        if (!reply.ok && reply.error?.code === 'method_not_found') {
          return []
        }
        const interpreted = pairedServerAsksServersRead.interpret(reply)
        return interpreted.accepted ? interpreted.value.servers : null
      })
    ])
    const serversOk = serversHalf.status === 'fulfilled' && serversHalf.value !== null
    if (statusHalf.status === 'rejected' && !serversOk) {
      return cached ?? null
    }
    const read: PairedServerHostRead = {
      installationId:
        statusHalf.status === 'fulfilled'
          ? statusHalf.value.installationId
          : (cached?.read.installationId ?? null),
      servers: serversOk ? serversHalf.value : (cached?.read.servers ?? [])
    }
    const machineName =
      statusHalf.status === 'fulfilled'
        ? statusHalf.value.machineName
        : (cached?.machineName ?? null)
    const entry: PairingCacheEntry = {
      read,
      machineName,
      at: Date.now(),
      epoch,
      hasUnknownSupport: read.servers.some((server) => server.supported === null)
    }
    if (client.getState() === 'connected' && clientEpoch(client) === epoch) {
      pairingCache.set(cacheKey, entry)
    }
    return entry
  })().finally(() => {
    if (pairingInFlight.get(cacheKey)?.promise === promise) {
      pairingInFlight.delete(cacheKey)
    }
  })

  pairingInFlight.set(cacheKey, { epoch, promise })
  return promise
}

export async function discoverPairedClients(input: {
  hostKey: string
  pairedHostId: string
  activeEnvId: string | null
  client: RpcClient | null
  pairedClient: RpcClient | null
  relayHosts: readonly MobileRelayHost[] | null
  allClients: readonly { hostId: string; client: RpcClient }[]
  catalog: readonly HostCatalogEntry[]
}): Promise<{
  activeInstallationId: string | null
  clientHosts: ResolvedClientHost[]
  fetchTargets: Map<string, RpcClient>
}> {
  const {
    hostKey,
    pairedHostId,
    activeEnvId,
    client,
    pairedClient,
    relayHosts,
    allClients,
    catalog
  } = input
  const catalogById = new Map(catalog.map((entry) => [entry.id, entry]))
  const candidates = new Map<string, CandidateHost>()
  const desktopKey = hostBotsKey(pairedHostId, LOCAL_EXECUTION_HOST_ID)
  if (pairedClient) {
    candidates.set(desktopKey, {
      client: pairedClient,
      label: labelForHost(pairedHostId, catalogById.get(pairedHostId), null),
      offline: pairedClient.getState() !== 'connected',
      pairedId: pairedHostId
    })
  }
  for (const server of pairedClient && relayHosts ? relayHosts : []) {
    candidates.set(hostBotsKey(pairedHostId, server.hostId), {
      client: scopeRpcClientToExecutionHost(pairedClient!, server.hostId),
      label: server.label,
      offline: server.relay !== 'ready'
    })
  }
  for (const entry of allClients) {
    if (entry.hostId !== pairedHostId && entry.client.getState() === 'connected') {
      candidates.set(hostBotsKey(entry.hostId, LOCAL_EXECUTION_HOST_ID), {
        client: entry.client,
        label: labelForHost(entry.hostId, catalogById.get(entry.hostId), null),
        offline: false,
        pairedId: entry.hostId
      })
    }
  }

  const needReverse =
    activeEnvId !== null ||
    [...candidates.keys()].some(
      (key) => key !== hostKey && !key.startsWith(`${pairedHostId}\nruntime:`)
    )
  const reads = new Map<string, PairedServerHostRead>()
  const machineNames = new Map<string, string | null>()
  let activeInstallationId: string | null = null

  if (needReverse) {
    const settled = await Promise.all(
      [...candidates.entries()]
        .filter(
          ([, candidate]) => !candidate.offline && candidate.client.getState() === 'connected'
        )
        .map(
          async ([key, candidate]) => [key, await readHostPairing(key, candidate.client)] as const
        )
    )
    for (const [key, entry] of settled) {
      if (entry) {
        reads.set(key, entry.read)
        machineNames.set(key, entry.machineName)
      }
    }
    activeInstallationId = reads.get(hostKey)?.installationId ?? null
  } else if (client && client.getState() === 'connected') {
    const statusReply = await readHostStatusReply(client).catch(() => null)
    activeInstallationId = statusReply
      ? (decodeHostStatusReply(statusReply)?.status?.hostDescriptor?.installationId ?? null)
      : null
  }

  let serverKey: string | null = null
  if (activeEnvId !== null) {
    serverKey = pairedServerKeyOf(reads.get(desktopKey), activeEnvId)
  } else if (needReverse) {
    serverKey = fingerprintPublicKeyB64(catalogById.get(pairedHostId)?.publicKeyB64 ?? '')
    if (!serverKey && activeInstallationId) {
      for (const [candidateKey, candidate] of candidates) {
        if (candidateKey === hostKey || !candidate.pairedId) {
          continue
        }
        const matched = relayHostsFeed(candidate.client)
          .getAllSnapshot()
          ?.find((server) => server.installationId === activeInstallationId)
        if (matched?.hostId.startsWith('runtime:')) {
          serverKey = pairedServerKeyOf(
            reads.get(candidateKey),
            matched.hostId.slice('runtime:'.length)
          )
          if (serverKey) {
            break
          }
        }
      }
    }
  }

  const clientHosts: ResolvedClientHost[] = []
  if (serverKey) {
    for (const [clientHostKey, installationId] of hostsPairedToServer(reads, serverKey, hostKey)) {
      const candidate = candidates.get(clientHostKey)
      if (!candidate) {
        continue
      }
      clientHosts.push({
        hostKey: clientHostKey,
        installationId,
        label: candidate.pairedId
          ? labelForHost(
              candidate.pairedId,
              catalogById.get(candidate.pairedId),
              machineNames.get(clientHostKey) ?? null
            )
          : candidate.label,
        offline: candidate.offline
      })
    }
  }

  const fetchTargets = new Map<string, RpcClient>()
  if (!activeEnvId && pairedClient && relayHosts) {
    for (const server of relayHosts) {
      if (server.relay === 'ready' && server.hostId.startsWith('runtime:')) {
        fetchTargets.set(
          hostBotsKey(pairedHostId, server.hostId),
          scopeRpcClientToExecutionHost(pairedClient, server.hostId)
        )
      }
    }
  }
  for (const matched of clientHosts) {
    const candidate = candidates.get(matched.hostKey)
    if (candidate && !matched.offline) {
      fetchTargets.set(matched.hostKey, candidate.client)
    }
  }

  return { activeInstallationId, clientHosts, fetchTargets }
}
