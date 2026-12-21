// TanStack host query for pairing identity (`status.get` + `pairedServerAsks.servers`) and cross-host source planning.
import { sha256 } from '@noble/hashes/sha256'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import {
  botMentionServer,
  resolveCrossHostMentionSources,
  type CrossHostMentionSource
} from '../../../src/shared/bots/bot-mention-targets'
import {
  hostsPairedToServer,
  pairedServerKeyOf,
  type PairedServerHostRead
} from '../../../src/shared/bots/paired-server-host-match'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { HostCatalogEntry } from '../host-catalog/host-profile'
import { loadHostCatalog } from '../host-catalog/host-store'
import { defineHostQuery } from '../query/host-query'
import type { HostQueryParams } from '../query/host-query-key'
import { ReadCrossedReconnectError } from '../query/host-query-errors'
import { readViewBase } from '../query/host-read-client'
import {
  connectionHostStatus,
  decodeHostStatusReply,
  hostConnectionEpoch,
  readHostStatusReply
} from '../query/host-status-query'
import { isMobileMethodUnavailableError } from '../transport/rpc/mobile-method-unavailable'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  relaysToServers,
  scopeRpcClientToExecutionHost
} from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { pairedServerAsksServersRead } from './host-bots-operations'
import { botClientId, hostBotsKey, relayInstall } from './host-bots-read'

export type PublicHostCatalogEntry = Pick<
  HostCatalogEntry,
  'id' | 'name' | 'personalName' | 'lastKnownMachineName' | 'publicKeyB64'
>
export type PairedServerHostSnapshot = {
  read: PairedServerHostRead
  machineName: string | null
  complete: boolean
  sourceId?: number
}
export type HostTarget = CrossHostMentionSource<string> & {
  pairedHostId: string
  exec: ExecutionHostId
  rpcClient: RpcClient
}

export async function loadPublicHostCatalog(): Promise<
  ReadonlyMap<string, PublicHostCatalogEntry>
> {
  const list = await loadHostCatalog()
  return new Map(
    list.map(({ id, name, personalName, lastKnownMachineName, publicKeyB64 }) => [
      id,
      { id, name, personalName, lastKnownMachineName, publicKeyB64 }
    ])
  )
}

export function fingerprintPublicKeyB64(b64: string): string | null {
  try {
    const bin = b64 ? atob(b64) : ''
    const d = bin ? sha256(Uint8Array.from(bin, (c) => c.charCodeAt(0))) : null
    return d
      ? btoa(String.fromCharCode(...d))
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/, '')
      : null
  } catch {
    return null
  }
}

const labelOf = (id: string, e?: PublicHostCatalogEntry, m: string | null = null) =>
  e?.personalName || e?.lastKnownMachineName || m || e?.name || id

export const pairedServerHostQuery = defineHostQuery<HostQueryParams, PairedServerHostSnapshot>({
  family: 'bots.pairedServerHost',
  staleTime: (q) => (q.state.data?.complete ? 60_000 : 0),
  gcTime: 5 * 60_000,
  refetchOnWindowFocus: false,
  retry: (n, err) => n < 1 && err instanceof ReadCrossedReconnectError,
  signal: { events: ['relayHostsChanged'], floorMs: 3000 },
  fetch: async (client, target, _i, prev) => {
    const base = readViewBase(client)
    const intermediary = base.requestRoute?.(undefined)?.intermediary
    if (target.exec !== LOCAL_EXECUTION_HOST_ID) {
      const intermediaryCaps = intermediary
        ? connectionHostStatus(intermediary)?.status.capabilities
        : undefined
      if (
        client.carriesRpcEnvelope?.() === false ||
        (intermediary && intermediaryCaps && !relaysToServers(intermediary, intermediaryCaps))
      ) {
        throw new Error('paired_server_host_unreadable')
      }
    }
    const feed = intermediary ? relayHostsFeed(intermediary) : null
    const readEpoch = () => {
      if (!feed || target.exec === LOCAL_EXECUTION_HOST_ID) {
        return hostConnectionEpoch(client)
      }
      const install = relayInstall(feed, target.exec) ?? ''
      const returns = feed.getServerReturns(target.exec)?.count ?? 0
      return `${hostConnectionEpoch(client)}|${install}|${returns}`
    }
    const epoch = readEpoch()
    const status = await readHostStatusReply(client)
      .then((r) => decodeHostStatusReply(r)?.status ?? null)
      .catch(() => null)
    const servers = await pairedServerAsksServersRead
      .request(client)
      .then((r) => {
        if (!r.ok && isMobileMethodUnavailableError(r.error?.code, r.error?.message)) {
          return []
        }
        const res = pairedServerAsksServersRead.interpret(r)
        return res.accepted ? res.value.servers : null
      })
      .catch(() => null)
    if (epoch !== readEpoch()) {
      throw new ReadCrossedReconnectError()
    }
    if (!status && !servers) {
      throw new Error('paired_server_host_unreadable')
    }
    const sourceId = botClientId(client)
    if (!status) {
      return {
        read: { installationId: null, servers: [] },
        machineName: null,
        complete: false,
        sourceId
      }
    }
    const verifiedInstallationId = status.hostDescriptor?.installationId ?? null
    const sameIdentity =
      prev !== undefined &&
      prev.sourceId === sourceId &&
      verifiedInstallationId !== null &&
      prev.read.installationId === verifiedInstallationId
    const nextServers = servers ?? (sameIdentity ? prev.read.servers : [])
    return {
      read: {
        installationId: verifiedInstallationId,
        servers: nextServers
      },
      machineName: status.machineName ?? null,
      complete: servers !== null && !nextServers.some((e) => e.supported === null),
      sourceId
    }
  }
})

export function buildRelayedServerTargets(
  pairedHostId: string,
  pairedClient: RpcClient | null,
  relayHosts: readonly MobileRelayHost[] | null,
  connected = pairedClient?.getState() === 'connected',
  hostCapabilities?: readonly string[]
): HostTarget[] {
  if (!pairedClient || !relayHosts?.length) {
    return []
  }
  const capabilities =
    hostCapabilities ?? connectionHostStatus(pairedClient)?.status.capabilities ?? []
  if (!relaysToServers(pairedClient, capabilities)) {
    return []
  }
  const out: HostTarget[] = []
  for (const s of relayHosts) {
    const server = botMentionServer(s.hostId)
    if (server) {
      out.push({
        hostKey: hostBotsKey(pairedHostId, s.hostId),
        pairedHostId,
        exec: s.hostId,
        rpcClient: scopeRpcClientToExecutionHost(pairedClient, s.hostId),
        installationId: s.installationId ?? null,
        server,
        hostLabel: s.label,
        offline: !connected || s.relay !== 'ready'
      })
    }
  }
  return out
}

export function buildPairingTargets(
  pairedHostId: string,
  pairedClient: RpcClient | null,
  serverTargets: readonly HostTarget[],
  allClients: readonly { hostId: string; client: RpcClient; connected?: boolean }[],
  catalogById: ReadonlyMap<string, PublicHostCatalogEntry>,
  pairedConnected = pairedClient?.getState() === 'connected'
): HostTarget[] {
  const byKey = new Map<string, HostTarget>()
  const add = (hostId: string, client: RpcClient, connected: boolean) => {
    const hostKey = hostBotsKey(hostId, LOCAL_EXECUTION_HOST_ID)
    if (!byKey.has(hostKey)) {
      byKey.set(hostKey, {
        hostKey,
        pairedHostId: hostId,
        exec: LOCAL_EXECUTION_HOST_ID,
        rpcClient: client,
        hostLabel: labelOf(hostId, catalogById.get(hostId)),
        offline: !connected
      })
    }
  }
  if (pairedClient) {
    add(pairedHostId, pairedClient, pairedConnected)
  }
  for (const e of allClients) {
    add(e.hostId, e.client, e.connected ?? e.client.getState() === 'connected')
  }
  if (pairedClient) {
    for (const s of serverTargets) {
      byKey.set(s.hostKey, s)
    }
  }
  return [...byKey.values()]
}

export function resolveMobileCrossHostSources(p: {
  hostKey: string
  pairedHostId: string
  activeEnvId: string | null
  activeInstallId: string | null
  serverTargets: readonly HostTarget[]
  pairingTargets: readonly HostTarget[]
  snapshots: ReadonlyMap<string, PairedServerHostSnapshot>
  catalogById: ReadonlyMap<string, PublicHostCatalogEntry>
}): HostTarget[] {
  if (!p.snapshots.size) {
    return resolveCrossHostMentionSources({
      activeHostKey: p.hostKey,
      activeInstallationId: p.activeInstallId,
      serverSources: p.activeEnvId ? [] : p.serverTargets,
      clientSources: []
    })
  }
  const byKey = new Map(p.pairingTargets.map((t) => [t.hostKey, t]))
  const reads = new Map<string, PairedServerHostRead>()
  for (const [k, s] of p.snapshots) {
    const t = byKey.get(k)
    if (
      t &&
      (s.sourceId === undefined || s.sourceId === botClientId(t.rpcClient)) &&
      (!t.installationId || s.read.installationId === t.installationId)
    ) {
      reads.set(k, s.read)
    }
  }
  let key = p.activeEnvId
    ? pairedServerKeyOf(reads.get(hostBotsKey(p.pairedHostId)), p.activeEnvId)
    : fingerprintPublicKeyB64(p.catalogById.get(p.pairedHostId)?.publicKeyB64 ?? '')
  if (!key && !p.activeEnvId && p.activeInstallId) {
    for (const c of p.pairingTargets) {
      if (c.hostKey === p.hostKey || c.exec !== LOCAL_EXECUTION_HOST_ID) {
        continue
      }
      const m = relayHostsFeed(c.rpcClient)
        .getAllSnapshot()
        ?.find((s) => s.installationId === p.activeInstallId)
      const envId = m ? botMentionServer(m.hostId) : null
      if ((key = envId ? pairedServerKeyOf(reads.get(c.hostKey), envId) : null)) {
        break
      }
    }
  }
  const clientSources: HostTarget[] = []
  if (key) {
    for (const [k, inst] of hostsPairedToServer(reads, key, p.hostKey)) {
      const c = byKey.get(k)
      if (!c) {
        continue
      }
      const m = p.snapshots.get(k)?.machineName ?? null
      clientSources.push({
        ...c,
        server: undefined,
        installationId: inst,
        client: inst,
        hostLabel:
          c.exec === LOCAL_EXECUTION_HOST_ID
            ? labelOf(c.pairedHostId, p.catalogById.get(c.pairedHostId), m)
            : c.hostLabel
      })
    }
  }
  return resolveCrossHostMentionSources({
    activeHostKey: p.hostKey,
    activeInstallationId: p.activeInstallId,
    serverSources: p.activeEnvId ? [] : p.serverTargets,
    clientSources
  })
}
