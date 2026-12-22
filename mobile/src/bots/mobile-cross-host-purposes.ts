// Remote-purposes TTL cache, per-host projection, host sync/fetch, and cross-host topology.
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { botHostKey } from '../../../src/shared/bots/bot-host-key'
import * as targets from '../../../src/shared/bots/bot-mention-targets'
import { PAIRED_SERVER_HOST_STALE_MS } from '../../../src/shared/bots/paired-server-host-store'
import { botTemplateText } from '../../../src/shared/bots/bot-template-text'
import type { Translate } from '../i18n/mobile-i18n'
import { connectionHostStatus } from '../query/host-status-query'
import type { MentionBot } from '../session/native-chat/composer/menus/use-mobile-native-chat-mention-bots'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RelayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { botRoster } from './bot-group-operations'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import * as store from './host-bot-store'
import type { PhoneBot } from './host-bots-operations'
import * as hRead from './host-bots-read'
import * as paired from './paired-server-host-query'

type PMap = ReadonlyMap<string, string>
type Target = paired.HostTarget
type Slice = targets.ScopedBotLookupSlice<MentionBot>
type Peer = { hostId: string; client: RpcClient; connected: boolean }
export type StagedHost = {
  sig: string
  src: number
  inst: string | null
  ep: string
  bots: readonly PhoneBot[]
  purposes: PMap
  t: Translate
  mentionBots: readonly MentionBot[]
  slice: Slice
}
export const EMPTY_CROSS_HOST: {
  scopeKey: string
  bots: readonly MentionBot[]
  slices: readonly Slice[]
  entries: readonly StagedHost[]
} = { scopeKey: '', bots: [], slices: [], entries: [] }
const NO_P: PMap = new Map()
const pCache = new Map<
  string,
  { map: PMap; at: number; src: number; inst: string | null; ep: string }
>()
export const watchRelayFeed = (feed: RelayHostsFeed, fn: () => void) => feed.observe(fn)
export const clearRemotePurposesCacheForTests = () => void pCache.clear()
const readP = (k: string, src: number, inst: string | null, ep?: string) => {
  const e = pCache.get(k)
  const ok = ep === undefined || (e?.ep === ep && Date.now() - e.at < 60_000)
  return e && e.src === src && (!inst || e.inst === inst) && ok ? e.map : undefined
}
const curBots = (k: string, src: number, inst: string | null, ep: string) =>
  store.listedHostBotsEpoch(k) === ep ? store.readListedHostBotsForSource(k, src, inst) : undefined
const hostMeta = (s: Target, f: RelayHostsFeed | null) =>
  [
    hRead.botListSource(s.rpcClient),
    s.installationId ?? null,
    hRead.botListEpoch(s.rpcClient, s.exec, f)
  ] as const

function projectHost(
  prev: StagedHost | undefined,
  s: Target,
  bots: readonly PhoneBot[],
  purposes: PMap,
  t: Translate,
  src: number,
  ep: string
): StagedHost {
  const sig = `${s.hostLabel}\0${s.offline ? 1 : 0}\0${s.server ?? ''}\0${s.client ?? ''}`
  if (prev?.bots === bots && prev.purposes === purposes && prev.t === t && prev.sig === sig) {
    return prev
  }
  const bdg = targets.deriveBotMentionHostBadge({
    isRemoteHost: true,
    hostLabel: s.hostLabel,
    hostOffline: s.offline
  })
  const scope = s.server ? { server: s.server } : s.client ? { client: s.client } : {}
  const extra = { ...scope, ...(bdg ? { hostLabel: bdg.label, hostOffline: bdg.offline } : {}) }
  const mentionBots = bots.map((b): MentionBot => ({
    key: botHostKey(s.hostKey, b.id),
    id: b.id,
    name: b.name,
    avatar: mobileBotAvatarSource(b),
    paused: b.paused,
    own: false,
    ...(purposes.has(b.id) ? { purpose: botTemplateText(purposes.get(b.id)!, t) } : {}),
    ...extra
  }))
  const slice = { ...scope, byId: new Map(mentionBots.map((m) => [m.id, m])) }
  return { sig, src, inst: s.installationId ?? null, ep, bots, purposes, t, mentionBots, slice }
}

export function syncCachedHost(
  staged: Map<string, StagedHost>,
  s: Target,
  feed: RelayHostsFeed | null,
  t: Translate
) {
  if (feed && s.exec !== LOCAL_EXECUTION_HOST_ID) {
    hRead.botRelayFeeds.set(s.rpcClient, feed)
  }
  const [src, inst, ep] = hostMeta(s, feed)
  let prev = staged.get(s.hostKey)
  const listed = store.readListedHostBotsForSource(s.hostKey, src, inst)
  const diff = !!inst && !!prev?.inst && prev.inst !== inst
  const bad = !!prev && (prev.src !== src || diff || (!s.offline && !listed && prev.ep === ep))
  if (bad) {
    staged.delete(s.hostKey)
    pCache.delete(s.hostKey)
    prev = undefined
  }
  const ready = s.offline ? (prev?.bots ?? listed) : curBots(s.hostKey, src, inst, ep)
  const purposes = !ready
    ? undefined
    : s.offline
      ? (prev?.purposes ?? readP(s.hostKey, src, inst) ?? NO_P)
      : ready.length
        ? readP(s.hostKey, src, inst, ep)
        : NO_P
  if (!ready || !purposes) {
    return { fetch: !s.offline, changed: bad, jobId: `${s.hostKey}\0${src}\0${ep}` }
  }
  const useEp = s.offline ? (prev?.ep ?? store.listedHostBotsEpoch(s.hostKey) ?? ep) : ep
  const next = projectHost(prev, s, ready, purposes, t, src, useEp)
  staged.set(s.hostKey, next)
  return { fetch: false, changed: bad || next !== prev, jobId: '' }
}

export async function fetchAndStageHost(
  staged: Map<string, StagedHost>,
  s: Target,
  feed: RelayHostsFeed | null,
  getT: () => Translate,
  wanted: () => boolean
) {
  const [src, inst, ep] = hostMeta(s, feed)
  const run = async (): Promise<'staged' | 'empty' | 'mismatch' | 'skip'> => {
    let bots = wanted() ? curBots(s.hostKey, src, inst, ep) : undefined
    if (wanted() && !bots) {
      const res = await hRead.readHostBots(s.rpcClient, s.hostKey, undefined, wanted)
      if (!wanted() || res.kind !== 'bots') {
        return 'skip'
      }
      if (!(bots = curBots(s.hostKey, src, inst, ep))) {
        staged.delete(s.hostKey)
        pCache.delete(s.hostKey)
        return 'mismatch'
      }
    }
    if (!wanted() || !bots) {
      return 'skip'
    }
    let purposes = bots.length ? readP(s.hostKey, src, inst, ep) : NO_P
    if (!purposes) {
      const o = await botRoster.request(s.rpcClient, { withoutChats: true }).catch(() => null)
      if (o && wanted() && hRead.botListEpoch(s.rpcClient, s.exec, feed) === ep) {
        const rows = botRoster.interpret(o).bots
        purposes = new Map(rows.flatMap((b) => (b.specialty ? [[b.id, b.specialty]] : [])))
        pCache.set(s.hostKey, { map: purposes, at: Date.now(), src, inst, ep })
      }
    }
    if (!wanted()) {
      return 'skip'
    }
    const prev = staged.get(s.hostKey)
    const next = projectHost(prev, s, bots, purposes ?? NO_P, getT(), src, ep)
    staged.set(s.hostKey, next)
    return next !== prev && bots.length > 0 ? 'staged' : 'empty'
  }
  const lim = paired.mobileMentionReadLimiter
  return (await lim.run(run, { wanted }).catch(() => undefined)) ?? 'skip'
}

export async function resolveCrossHostTopology(
  p: {
    client: RpcClient
    dk: RpcClient | null
    hostKey: string
    id: string
    env: string | null
    inst: string | null
    feed: RelayHostsFeed | null
    caps: readonly string[]
    others: readonly Peer[]
  },
  wanted: () => boolean,
  onEarly: (targets: readonly Target[]) => void
) {
  const { client, dk, hostKey, id, env, inst, feed, caps, others } = p
  const up = dk?.getState() === 'connected'
  let hosts = feed?.getAllSnapshot() ?? null
  let live = hosts !== null
  if (!live && feed) {
    const last = feed.getLastReadSnapshot()
    if (up && last?.length && env === null) {
      onEarly(paired.buildRelayedServerTargets(id, dk, last, false, caps))
    }
    const read = () => feed.readAll().catch(() => null)
    const res = up ? await paired.mobileMentionReadLimiter.run(read, { wanted }) : null
    live = Array.isArray(res)
    hosts = live ? (res ?? null) : (feed.getLastReadSnapshot() ?? last)
  }
  const srv = paired.buildRelayedServerTargets(id, dk, hosts, live && up, caps)
  const snaps = new Map<string, paired.PairedServerHostSnapshot>()
  let pairs: Target[] = []
  let cat: ReadonlyMap<string, paired.PublicHostCatalogEntry> = new Map()
  if (wanted() && (env !== null || others.length > 0)) {
    if (env === null && srv.length > 0) {
      onEarly(srv)
    }
    cat = await paired.loadPublicHostCatalog().catch(() => new Map())
    pairs = paired.buildPairingTargets(id, dk, srv, others, cat, up)
    const [now, ps] = [Date.now(), paired.mobilePairedServerHostStore]
    const need = pairs.filter((t) => {
      const e = ps.getEntry(t.hostKey)
      const ok = e?.complete && now - e.at < PAIRED_SERVER_HOST_STALE_MS
      return !t.offline && !(ok && paired.isPairedSnapshotValid(t, e))
    })
    if (wanted()) {
      await Promise.all(need.map((t) => paired.requestPairedServerHost(t, { wanted })))
    }
    for (const t of pairs) {
      const e = ps.getEntry(t.hostKey)
      if (paired.isPairedSnapshotValid(t, e, !t.offline)) {
        snaps.set(t.hostKey, { read: e.read, complete: e.complete, ...e.meta })
      }
    }
  }
  if (!wanted()) {
    return null
  }
  const stInst = connectionHostStatus(client)?.status.hostDescriptor?.installationId
  const activeInstallId = inst ?? stInst ?? snaps.get(hostKey)?.read.installationId ?? null
  return paired.resolveMobileCrossHostSources({
    hostKey,
    pairedHostId: id,
    activeEnvId: env,
    activeInstallId,
    serverTargets: srv,
    pairingTargets: pairs,
    snapshots: snaps,
    catalogById: cat
  })
}
