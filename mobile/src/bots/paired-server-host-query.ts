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
import { defineHostQuery } from '../query/host-query'
import { ReadCrossedReconnectError } from '../query/host-query-errors'
import {
  decodeHostStatusReply,
  hostConnectionEpoch,
  readHostStatusReply
} from '../query/host-status-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { pairedServerAsksServersRead } from './host-bots-operations'
import { hostBotsKey } from './host-bots-read'

export type PairedServerHostSnapshot = {
  read: PairedServerHostRead
  machineName: string | null
  complete: boolean
}
export type HostTarget = CrossHostMentionSource<string> & {
  pairedHostId: string
  exec: ExecutionHostId
  rpcClient: RpcClient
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

const labelOf = (id: string, e?: HostCatalogEntry, m: string | null = null) =>
  e?.personalName || e?.lastKnownMachineName || m || e?.name || id

export const pairedServerHostQuery = defineHostQuery<
  Record<string, never>,
  PairedServerHostSnapshot
>({
  family: 'bots.pairedServerHost',
  staleTime: (q) => (q.state.data?.complete ? 60_000 : 0),
  gcTime: 5 * 60_000,
  refetchOnWindowFocus: false,
  retry: (n, err) => n < 1 && err instanceof ReadCrossedReconnectError,
  signal: { events: ['relayHostsChanged'], floorMs: 3000 },
  fetch: async (client, _t, _i, prev) => {
    const epoch = hostConnectionEpoch(client)
    const [status, servers] = await Promise.all([
      readHostStatusReply(client)
        .then((r) => decodeHostStatusReply(r)?.status ?? null)
        .catch(() => null),
      pairedServerAsksServersRead
        .request(client)
        .then((r) =>
          !r.ok && r.error?.code === 'method_not_found'
            ? []
            : ((res) => (res.accepted ? res.value.servers : null))(
                pairedServerAsksServersRead.interpret(r)
              )
        )
        .catch(() => null)
    ])
    if (epoch !== hostConnectionEpoch(client)) {
      throw new ReadCrossedReconnectError()
    }
    if (!status && !servers) {
      throw new Error('paired_server_host_unreadable')
    }
    const read: PairedServerHostRead = {
      installationId: status
        ? (status.hostDescriptor?.installationId ?? null)
        : (prev?.read.installationId ?? null),
      servers: servers ?? prev?.read.servers ?? []
    }
    return {
      read,
      machineName: status ? (status.machineName ?? null) : (prev?.machineName ?? null),
      complete: Boolean(status && servers) && !read.servers.some((e) => e.supported === null)
    }
  }
})

export function buildRelayedServerTargets(
  pairedHostId: string,
  pairedClient: RpcClient | null,
  relayHosts: readonly MobileRelayHost[] | null
): HostTarget[] {
  if (!pairedClient || !relayHosts?.length) {
    return []
  }
  const off = pairedClient.getState() !== 'connected'
  return relayHosts.flatMap((s) => {
    const server = botMentionServer(s.hostId)
    return server
      ? [
          {
            hostKey: hostBotsKey(pairedHostId, s.hostId),
            pairedHostId,
            exec: s.hostId,
            rpcClient: scopeRpcClientToExecutionHost(pairedClient, s.hostId),
            installationId: s.installationId ?? null,
            server,
            hostLabel: s.label,
            offline: off || s.relay !== 'ready'
          }
        ]
      : []
  })
}

export function buildPairingTargets(
  pairedHostId: string,
  pairedClient: RpcClient | null,
  serverTargets: readonly HostTarget[],
  allClients: readonly { hostId: string; client: RpcClient }[],
  catalogById: ReadonlyMap<string, HostCatalogEntry>
): HostTarget[] {
  const locals = pairedClient
    ? [{ hostId: pairedHostId, client: pairedClient }, ...allClients]
    : allClients
  const byKey = new Map<string, HostTarget>()
  for (const { hostId, client } of locals) {
    const hostKey = hostBotsKey(hostId, LOCAL_EXECUTION_HOST_ID)
    if (!byKey.has(hostKey)) {
      byKey.set(hostKey, {
        hostKey,
        pairedHostId: hostId,
        exec: LOCAL_EXECUTION_HOST_ID,
        rpcClient: client,
        hostLabel: labelOf(hostId, catalogById.get(hostId)),
        offline: client.getState() !== 'connected'
      })
    }
  }
  for (const s of pairedClient ? serverTargets : []) {
    byKey.set(s.hostKey, s)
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
  catalogById: ReadonlyMap<string, HostCatalogEntry>
}): HostTarget[] {
  const reads = new Map([...p.snapshots].map(([k, s]) => [k, s.read]))
  const keyFromHost = (c: HostTarget) => {
    const m =
      c.hostKey !== p.hostKey && c.exec === LOCAL_EXECUTION_HOST_ID
        ? relayHostsFeed(c.rpcClient)
            .getAllSnapshot()
            ?.find((s) => s.installationId === p.activeInstallId)
        : null
    const envId = m ? botMentionServer(m.hostId) : null
    return envId ? pairedServerKeyOf(reads.get(c.hostKey), envId) : null
  }
  const key =
    (p.activeEnvId
      ? pairedServerKeyOf(reads.get(hostBotsKey(p.pairedHostId)), p.activeEnvId)
      : fingerprintPublicKeyB64(p.catalogById.get(p.pairedHostId)?.publicKeyB64 ?? '')) ??
    (!p.activeEnvId && p.activeInstallId ? p.pairingTargets.map(keyFromHost).find(Boolean) : null)
  const byKey = new Map(p.pairingTargets.map((t) => [t.hostKey, t]))
  const clientSources = key
    ? [...hostsPairedToServer(reads, key, p.hostKey)].flatMap(([k, inst]) => {
        const c = byKey.get(k)
        if (!c) {
          return []
        }
        const m = p.snapshots.get(k)?.machineName ?? null
        const hostLabel =
          c.exec === LOCAL_EXECUTION_HOST_ID
            ? labelOf(c.pairedHostId, p.catalogById.get(c.pairedHostId), m)
            : c.hostLabel
        return [{ ...c, server: undefined, installationId: inst, client: inst, hostLabel }]
      })
    : []
  return resolveCrossHostMentionSources({
    activeHostKey: p.hostKey,
    activeInstallationId: p.activeInstallId,
    serverSources: p.activeEnvId ? [] : p.serverTargets,
    clientSources
  })
}
