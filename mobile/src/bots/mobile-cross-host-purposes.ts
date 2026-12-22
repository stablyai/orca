// Remote-purposes TTL cache, per-host projection, host sync/fetch, pruning, and topology.
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { botHostKey } from '../../../src/shared/bots/bot-host-key'
import * as targets from '../../../src/shared/bots/bot-mention-targets'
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
type Meta = readonly [src: number, inst: string, ep: string]
type Peer = { hostId: string; client: RpcClient; connected: boolean }
export type StagedHost = {
  sig: string
  meta: Meta
  bots: readonly PhoneBot[]
  purposes: PMap
  t: Translate
  mentionBots: readonly MentionBot[]
  slice: Slice
}
const NO_P: PMap = new Map()
const pCache = new Map<string, { map: PMap; at: number; m: Meta }>()
const readerKeys = new Map<symbol, ReadonlySet<string>>()
export const EMPTY_CROSS_HOST: {
  scopeKey: string
  bots: readonly MentionBot[]
  slices: readonly Slice[]
  entries: readonly StagedHost[]
} = { scopeKey: '', bots: [], slices: [], entries: [] }
export const emptyScope = (scopeKey: string) => ({
  scopeKey,
  staged: new Map<string, StagedHost>(),
  byKey: new Map<string, Target>(),
  published: EMPTY_CROSS_HOST
})
const dropHost = (staged: Map<string, StagedHost>, k: string) => {
  staged.delete(k)
  pCache.delete(k)
}

export const crossHostReader = (id: symbol | null, keys?: ReadonlySet<string> | null) => {
  if (!id || keys === undefined) {
    void (id && readerKeys.set(id, new Set()))
    return
  }
  const ok =
    keys === null ? readerKeys.delete(id) : readerKeys.has(id) && !!readerKeys.set(id, keys)
  if (!ok) {
    return
  }
  const keep = new Set([...readerKeys.values()].flatMap((s) => [...s]))
  pCache.forEach((_v, k) => (keep.has(k) ? undefined : pCache.delete(k)))
  paired.mobilePairedServerHostStore.prune(keep)
}
export const remotePurposesCacheSizeForTests = () => pCache.size
export const watchRelayFeed = (f: RelayHostsFeed, fn: () => void) => f.observe(fn)
const readP = (k: string, src: number, inst: string | null, ep?: string) => {
  const e = pCache.get(k)
  const ok = ep === undefined || (e?.m[2] === ep && Date.now() - e.at < 60_000)
  return e && e.m[0] === src && !!inst && e.m[1] === inst && ok ? e.map : undefined
}
const curBots = (k: string, src: number, inst: string | null, ep: string) =>
  store.listedHostBotsEpoch(k) === ep ? store.readListedHostBotsForSource(k, src, inst) : undefined
const verifiedInst = (k: string, src: number, raw: string | null, ep: string, off: boolean) => {
  const m = raw || off ? null : store.listedHostBotsMeta(k)
  return raw || off ? raw : m?.source === src && m.epoch === ep ? (m.installationId ?? null) : null
}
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
  meta: Meta
): StagedHost {
  const { hostLabel, offline: hostOffline, server, client } = s
  const sig = `${hostLabel}\0${hostOffline ? 1 : 0}\0${server ?? ''}\0${client ?? ''}`
  const same = prev?.bots === bots && prev.purposes === purposes && prev.t === t
  if (same && prev.sig === sig && prev.meta[1] === meta[1]) {
    return prev
  }
  const bdg = targets.deriveBotMentionHostBadge({ isRemoteHost: true, hostLabel, hostOffline })
  const scope = server ? { server } : client ? { client } : {}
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
  return { sig, meta, bots, purposes, t, mentionBots, slice }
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
  const [k, [src, rawInst, ep]] = [s.hostKey, hostMeta(s, feed)]
  const inst = verifiedInst(k, src, rawInst, ep, s.offline)
  let prev = staged.get(k)
  const listed = store.readListedHostBotsForSource(k, src, inst)
  const wrongId = prev && (prev.meta[0] !== src || !inst || prev.meta[1] !== inst)
  const bad = Boolean(wrongId || (prev && !s.offline && !listed && prev.meta[2] === ep))
  if (bad) {
    dropHost(staged, k)
    prev = undefined
  }
  const bots = s.offline ? (prev?.bots ?? listed) : curBots(k, src, inst, ep)
  const offP = prev?.purposes ?? readP(k, src, inst) ?? NO_P
  const p = s.offline ? offP : bots?.length ? readP(k, src, inst, ep) : NO_P
  if (!bots || !p || !inst) {
    return { fetch: !s.offline, changed: bad, jobId: `${k}\0${src}\0${ep}` }
  }
  const useEp = s.offline ? (prev?.meta[2] ?? store.listedHostBotsEpoch(k) ?? ep) : ep
  const next = projectHost(prev, s, bots, p, t, [src, inst, useEp])
  staged.set(k, next)
  return { fetch: false, changed: bad || next !== prev, jobId: '' }
}

export async function fetchAndStageHost(
  staged: Map<string, StagedHost>,
  s: Target,
  feed: RelayHostsFeed | null,
  getT: () => Translate,
  wanted: () => boolean
) {
  const [k, [src, rawInst, ep]] = [s.hostKey, hostMeta(s, feed)]
  const run = async (): Promise<'staged' | 'flush' | 'empty' | 'skip'> => {
    let inst = verifiedInst(k, src, rawInst, ep, false)
    let bots = wanted() ? curBots(k, src, inst, ep) : undefined
    if (wanted() && !bots) {
      const res = await hRead.readHostBots(s.rpcClient, k, undefined, wanted)
      if (!wanted() || res.kind !== 'bots') {
        return 'skip'
      }
      inst = verifiedInst(k, src, rawInst, ep, false)
      if (!inst || !(bots = curBots(k, src, inst, ep))) {
        dropHost(staged, k)
        return 'flush'
      }
    }
    if (!wanted() || !bots || !inst) {
      return 'skip'
    }
    let p = bots.length ? readP(k, src, inst, ep) : NO_P
    if (!p) {
      const o = await botRoster.request(s.rpcClient, { withoutChats: true }).catch(() => null)
      if (o && wanted() && hRead.botListEpoch(s.rpcClient, s.exec, feed) === ep) {
        const rows = botRoster.interpret(o).bots
        p = new Map(rows.flatMap((b) => (b.specialty ? [[b.id, b.specialty]] : [])))
        pCache.set(k, { map: p, at: Date.now(), m: [src, inst, ep] })
      }
    }
    if (!wanted()) {
      return 'skip'
    }
    const prev = staged.get(k)
    const next = projectHost(prev, s, bots, p ?? NO_P, getT(), [src, inst, ep])
    staged.set(k, next)
    if (next === prev) {
      return 'empty'
    }
    return bots.length ? 'staged' : prev?.mentionBots.length ? 'flush' : 'empty'
  }
  const lim = paired.mobileMentionReadLimiter
  return (await lim.run(run, { wanted }).catch(() => undefined)) ?? 'skip'
}

export async function resolveCrossHostTopology(
  args: readonly [RpcClient, RpcClient | null, string, string, string | null, string | null],
  ctx: readonly [RelayHostsFeed | null, readonly string[], readonly Peer[], symbol | null],
  wanted: () => boolean,
  onEarly: (targets: readonly Target[]) => void
) {
  const [[client, dk, hostKey, id, env, inst], [feed, caps, others, readerId]] = [args, ctx]
  if (!feed && !others.length) {
    crossHostReader(readerId, new Set([hostKey, hRead.hostBotsKey(id)]))
    return []
  }
  const up = dk?.getState() === 'connected'
  let [hosts, live] = [feed?.getAllSnapshot() ?? null, feed?.getAllSnapshot() !== null]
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
  let [pairs, cat]: [Target[], ReadonlyMap<string, paired.PublicHostCatalogEntry>] = [[], new Map()]
  if (wanted() && (env !== null || others.length > 0)) {
    if (env === null && srv.length > 0) {
      onEarly(srv)
    }
    cat = await paired.loadPublicHostCatalog().catch(() => new Map())
    pairs = paired.buildPairingTargets(id, dk, srv, others, cat, up)
    if (wanted()) {
      const online = pairs.filter((t) => !t.offline)
      await Promise.all(online.map((t) => paired.requestPairedServerHost(t, { wanted })))
    }
    for (const t of pairs) {
      const e = paired.mobilePairedServerHostStore.getEntry(t.hostKey)
      if (paired.isPairedSnapshotValid(t, e, !t.offline)) {
        snaps.set(t.hostKey, { read: e.read, complete: e.complete, ...e.meta })
      }
    }
  }
  if (!wanted()) {
    return null
  }
  if (!feed || live || hosts !== null) {
    const keep = [hostKey, hRead.hostBotsKey(id), ...[...srv, ...pairs].map((t) => t.hostKey)]
    crossHostReader(readerId, new Set(keep))
  }
  const stInst = connectionHostStatus(client)?.status.hostDescriptor?.installationId
  return paired.resolveMobileCrossHostSources({
    hostKey,
    pairedHostId: id,
    activeEnvId: env,
    activeInstallId: inst ?? stInst ?? snaps.get(hostKey)?.read.installationId ?? null,
    serverTargets: srv,
    pairingTargets: pairs,
    snapshots: snaps,
    catalogById: cat
  })
}
