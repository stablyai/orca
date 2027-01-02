// External store for pairing identity (`status.get` -> `pairedServerAsks.servers`) and cross-host source planning.
import { sha256 } from '@noble/hashes/sha256'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  botMentionServer,
  resolveCrossHostMentionSources,
  type CrossHostMentionSource
} from '#shared/bots/chats/bot-mention-targets'
import {
  pairedServerKeyOf,
  resolvePairedServerClients,
  type PairedServerHostRead
} from '#shared/bots/hosts/paired-server-host-match'
import * as hsStore from '#shared/bots/hosts/paired-server-host-store'
import type { MobileRelayHost } from '#shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { HostCatalogEntry } from '../../host-catalog/host-profile'
import { loadHostCatalog } from '../../host-catalog/host-store'
import { readViewBase } from '../../query/host-read-client'
import {
  connectionHostStatus,
  decodeHostStatusReply,
  hostConnectionEpoch,
  readHostStatusReply
} from '../../query/host-status-query'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  relaysToServers,
  scopeRpcClientToExecutionHost
} from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import { pairedServerAsksServersRead } from '../core/host-bots-operations'
import { botClientId, hostBotsKey, relayInstall } from '../core/host-bots-read'
import { mobileMentionReadLimiter } from '../create/use-bot-purposes'

export type PublicHostCatalogEntry = Pick<
  HostCatalogEntry,
  'id' | 'name' | 'personalName' | 'lastKnownMachineName' | 'publicKeyB64'
>
export type PairedServerHostMeta = { machineName: string | null; sourceId: number; epoch: string }
export type PairedServerHostSnapshot = {
  read: PairedServerHostRead
  machineName: string | null
  complete: boolean
  sourceId?: number
  epoch?: string
}
export type HostTarget = CrossHostMentionSource<string> & {
  pairedHostId: string
  exec: ExecutionHostId
  rpcClient: RpcClient
  restorableOffline: boolean
}

export const mobilePairedServerHostStore = hsStore.createPairedServerHostStore<
  string,
  PairedServerHostMeta
>()
export { mobileMentionReadLimiter }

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

const interOf = (c: RpcClient, ex: ExecutionHostId) =>
  ex === LOCAL_EXECUTION_HOST_ID
    ? undefined
    : readViewBase(c).requestRoute?.(undefined)?.intermediary

export const pairedHostEpoch = (c: RpcClient, exec: ExecutionHostId): string => {
  const inter = interOf(c, exec)
  const [feed, base] = [inter ? relayHostsFeed(inter) : undefined, hostConnectionEpoch(c)]
  const r = `${base}|${relayInstall(feed, exec) ?? ''}|${feed?.getServerReturns(exec)?.count ?? 0}`
  return exec === LOCAL_EXECUTION_HOST_ID ? base : r
}

type Entry = hsStore.PairedServerHostStoreEntry<PairedServerHostMeta>
type ValidTarget = Pick<HostTarget, 'rpcClient' | 'exec' | 'installationId'>

export function isPairedSnapshotValid(
  t: ValidTarget,
  e: Entry | undefined,
  requireEpoch = true
): e is Entry & { meta: PairedServerHostMeta } {
  const inst = e?.read.installationId
  const allowStale = !requireEpoch && (t.exec === LOCAL_EXECUTION_HOST_ID || !!t.installationId)
  const sameEp = allowStale || e?.meta?.epoch === pairedHostEpoch(t.rpcClient, t.exec)
  const idOk =
    (!t.installationId || inst === t.installationId) &&
    e?.meta?.sourceId === botClientId(t.rpcClient)
  return Boolean(e?.meta && inst && idOk && sameEp)
}

type ReqTarget = ValidTarget & Pick<HostTarget, 'hostKey'>
/** Serialized pairing read (`status.get` -> `wanted`/`epoch` -> `pairedServerAsks.servers`, peak 1 RPC). */
export function requestPairedServerHost(
  t: ReqTarget,
  opts?: { fresh?: boolean; wanted?: () => boolean }
): Promise<void> {
  const [wanted, ps] = [opts?.wanted, mobilePairedServerHostStore]
  const inter = interOf(t.rpcClient, t.exec)
  const caps = inter ? connectionHostStatus(inter)?.status.capabilities : undefined
  const noEnv = t.rpcClient.carriesRpcEnvelope?.() === false
  const badR = noEnv || Boolean(inter && caps && !relaysToServers(inter, caps))
  if (wanted?.() === false || (t.exec !== LOCAL_EXECUTION_HOST_ID && badR)) {
    return Promise.resolve()
  }
  const cur = ps.getEntry(t.hostKey)
  const oldInst = cur?.read.installationId
  void (t.installationId && oldInst && oldInst !== t.installationId && ps.deleteEntry(t.hostKey))
  const fresh = opts?.fresh === true || (cur !== undefined && !isPairedSnapshotValid(t, cur))
  const ep = () => pairedHostEpoch(t.rpcClient, t.exec)
  const run = async (isWanted: () => boolean) => {
    const [epoch, sourceId] = [ep(), botClientId(t.rpcClient)]
    const rSt = await readHostStatusReply(t.rpcClient).catch(() => null)
    const st = rSt ? (decodeHostStatusReply(rSt)?.status ?? null) : null
    const inst = st?.hostDescriptor?.installationId?.trim() || null
    if (!isWanted() || epoch !== ep() || !st || !inst) {
      return undefined
    }
    const rSrv = await pairedServerAsksServersRead.request(t.rpcClient).catch(() => null)
    if (!isWanted() || epoch !== ep()) {
      return undefined
    }
    const err = rSrv && !rSrv.ok ? rSrv.error : undefined
    const unavail = Boolean(err && isMobileMethodUnavailableError(err.code, err.message))
    const res = rSrv ? pairedServerAsksServersRead.interpret(rSrv) : null
    const servers = !rSrv ? null : unavail ? [] : res?.accepted ? res.value.servers : null
    const kept = ps.getEntry(t.hostKey)
    const okKept = isPairedSnapshotValid(t, kept) && kept.read.installationId === inst
    const next = servers ?? (okKept ? kept.read.servers : [])
    const complete = servers !== null && !next.some((e) => e.supported === null)
    const meta = { machineName: st.machineName ?? null, sourceId, epoch }
    return { read: { installationId: inst, servers: next }, complete, meta }
  }
  const read = (_k: unknown, w: () => boolean) =>
    mobileMentionReadLimiter.run(() => run(w), { wanted: w })
  const flightKey = `${botClientId(t.rpcClient)}\0${ep()}`
  return ps.request(t.hostKey, read, { fresh, wanted, flightKey })
}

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
  const authFailed = pairedClient.getState() === 'auth-failed'
  const out: HostTarget[] = []
  for (const s of relayHosts) {
    const server = botMentionServer(s.hostId)
    if (server) {
      const installationId = s.installationId?.trim() || null
      out.push({
        hostKey: hostBotsKey(pairedHostId, s.hostId),
        pairedHostId,
        exec: s.hostId,
        rpcClient: scopeRpcClientToExecutionHost(pairedClient, s.hostId),
        installationId,
        server,
        hostLabel: s.label,
        offline: !connected || s.relay !== 'ready',
        // One listed ready is away too while the phone has lost its computer.
        restorableOffline: !authFailed && s.relay !== 'update-needed' && Boolean(installationId)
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
        offline: !connected,
        restorableOffline: false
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

export function mergeCrossHostMentionSources(p: {
  activeHostKey: string
  activeInstallationId: string | null
  serverSources: readonly HostTarget[]
  clientSources: readonly HostTarget[]
}): HostTarget[] {
  const liveClientInstalls = new Set(
    p.clientSources.flatMap((c) =>
      !c.offline && c.installationId?.trim() ? [c.installationId] : []
    )
  )
  const serverSources = liveClientInstalls.size
    ? p.serverSources.filter(
        (s) => !(s.offline && s.installationId?.trim() && liveClientInstalls.has(s.installationId))
      )
    : p.serverSources
  return resolveCrossHostMentionSources({
    activeHostKey: p.activeHostKey,
    activeInstallationId: p.activeInstallationId,
    serverSources,
    clientSources: p.clientSources
  })
}

export function resolveMobileCrossHostSources(p: {
  hostKey: string
  pairedHostId: string
  activeEnvId: string | null
  activeInstallId: string | null
  activePeerFingerprint?: string | null
  serverTargets: readonly HostTarget[]
  pairingTargets: readonly HostTarget[]
  snapshots: ReadonlyMap<string, PairedServerHostSnapshot>
  catalogById: ReadonlyMap<string, PublicHostCatalogEntry>
  onClientSources?: (clients: readonly HostTarget[]) => void
}): HostTarget[] {
  const byKey = new Map(p.pairingTargets.map((t) => [t.hostKey, t]))
  const reads = new Map<string, PairedServerHostRead>()
  for (const [k, s] of p.snapshots) {
    const t = byKey.get(k)
    const srcOk = !t || s.sourceId === undefined || s.sourceId === botClientId(t.rpcClient)
    const instOk = !t?.installationId || s.read.installationId === t.installationId
    if (s.read.installationId && srcOk && instOk) {
      reads.set(k, s.read)
    }
  }
  const directFp = p.activePeerFingerprint?.trim() || null
  const pubKey = p.catalogById.get(p.pairedHostId)?.publicKeyB64 ?? ''
  let key = p.activeEnvId ? null : (directFp ?? fingerprintPublicKeyB64(pubKey))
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
  for (const [k, inst] of resolvePairedServerClients({
    reads,
    serverHostId: p.hostKey,
    localHostId: hostBotsKey(p.pairedHostId),
    environmentId: p.activeEnvId,
    directServerKey: key
  })) {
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
      restorableOffline: false,
      hostLabel:
        c.exec === LOCAL_EXECUTION_HOST_ID
          ? labelOf(c.pairedHostId, p.catalogById.get(c.pairedHostId), m)
          : c.hostLabel
    })
  }
  p.onClientSources?.(clientSources)
  return mergeCrossHostMentionSources({
    activeHostKey: p.hostKey,
    activeInstallationId: p.activeInstallId,
    serverSources: p.activeEnvId ? [] : p.serverTargets,
    clientSources
  })
}
