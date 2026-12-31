// Remote-purposes TTL cache, per-host projection, host sync/fetch, pruning, and topology.
import { LOCAL_EXECUTION_HOST_ID as L } from '#shared/execution-host/execution-host'
import { botFallback } from '#shared/bots/avatars/bot-avatar-fallback'
import { botHostKey } from '#shared/bots/hosts/bot-host-key'
import * as targets from '#shared/bots/chats/bot-mention-targets'
import { botTemplateText } from '#shared/bots/create/bot-template-text'
import type { Translate } from '../../i18n/mobile-i18n'
import { connectionHostStatus } from '../../query/host-status-query'
import type { MentionBot } from '../../session/native-chat/composer/menus/use-mobile-native-chat-mention-bots'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RelayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import { botRoster } from '../bot-group-operations'
import { mobileBotAvatarSource, type MobileBotAvatarSource } from '../host-bot-row-facts'
import * as store from '../core/host-bot-store'
import type { PhoneBot } from '../core/host-bots-operations'
import * as hRead from '../core/host-bots-read'
import {
  keepMentionBotListing,
  reconcileMentionListingsWithRelayHosts,
  type KeptMentionBot
} from './kept-mention-bot-listings'
import * as paired from './paired-server-host-query'

type PMap = ReadonlyMap<string, string>
type Target = paired.HostTarget
type Feed = RelayHostsFeed | null
type Keys = Iterable<string>
type BoolFn = () => boolean
type Slice = targets.ScopedBotLookupSlice<MentionBot>
type Meta = readonly [src: number, inst: string, ep: string]
type Peer = { hostId: string; client: RpcClient; connected: boolean }
type StagedBot = PhoneBot | KeptMentionBot
export type StagedHost = {
  hostKey: string
  sig: string
  meta: Meta
  bots: readonly StagedBot[]
  purposes: PMap
  t: Translate
  mentionBots: readonly MentionBot[]
  slice: Slice
  restored?: true
}
type RemoteCollisionHost = {
  hostKey: string
  bots: readonly StagedBot[]
}
type Staged = Map<string, StagedHost>
const NO_P: PMap = new Map()
const pCache = new Map<string, { map: PMap; at: number; m: Meta }>()
const [readerKeys, peerKeys] = [new Map<symbol, [Set<string>, Set<string>]>(), new Set<string>()]
const [lim, pStore] = [paired.mobileMentionReadLimiter, paired.mobilePairedServerHostStore]
export const EMPTY_CROSS_HOST: {
  scopeKey: string
  bots: readonly MentionBot[]
  slices: readonly Slice[]
  entries: readonly StagedHost[]
  roster: readonly RemoteCollisionHost[]
} = { scopeKey: '', bots: [], slices: [], entries: [], roster: [] }
export type ScopeState = {
  scopeKey: string
  staged: Staged
  byKey: Map<string, Target>
  clients: readonly Target[]
  clientsFp: string | null
  published: typeof EMPTY_CROSS_HOST
  revocationGen: number
  restoredChecked: Map<string, string>
  restoreInFlight: Promise<void> | null
}
export const emptyScope = (scopeKey: string, revocationGen = 0): ScopeState => ({
  scopeKey,
  staged: new Map(),
  byKey: new Map(),
  clients: [],
  clientsFp: null,
  published: EMPTY_CROSS_HOST,
  revocationGen,
  restoredChecked: new Map(),
  restoreInFlight: null
})
const dropHost = (s: Staged, k: string) => (s.delete(k), pCache.delete(k))
const addAll = (set: Set<string> | undefined, ks?: Keys, on?: (k: string) => void) =>
  void (set && ks && [...ks].forEach((k) => (set.add(k), on?.(k))))
export function crossHostReader(id: symbol | null, d?: Keys | null, r?: Keys) {
  const cur = id ? readerKeys.get(id) : undefined
  if (!id || d === undefined || (d === null ? !readerKeys.delete(id) : !cur)) {
    return void (id && d === undefined && readerKeys.set(id, [new Set(), new Set()]))
  }
  void (d !== null && cur && ((cur[0] = new Set(d)), r && (cur[1] = new Set(r))))
  const keep = new Set<string>()
  readerKeys.forEach(([dk, rk]) => (addAll(keep, dk), addAll(keep, rk)))
  keep.forEach((k) => void (store.cancelPendingHostBotsEviction(k) && peerKeys.add(k)))
  pCache.forEach((_v, k) => void (!keep.has(k) && pCache.delete(k)))
  pStore.prune(keep)
  const ev = store.evictUnwatchedHostBots
  peerKeys.forEach((k) => void (!keep.has(k) && (peerKeys.delete(k), ev(k))))
}
export const watchRelayFeed = (f: RelayHostsFeed, fn: () => void) => f.observe(fn)
const isFresh = (at: number | null) => at !== null && Date.now() - at < 60_000
const readP = (k: string, src: number, inst: string | null, ep?: string) => {
  const e = pCache.get(k)
  const ok = ep === undefined || (e?.m[2] === ep && isFresh(e.at))
  return e && e.m[0] === src && !!inst && e.m[1] === inst && ok ? e.map : undefined
}
const curBots = (k: string, src: number, inst: string | null, ep: string, stale = false) =>
  (stale || isFresh(store.listedHostBotsUpdatedAt(k))) && store.listedHostBotsEpoch(k) === ep
    ? store.readListedHostBotsForSource(k, src, inst)
    : undefined
const verifiedInst = (k: string, src: number, raw: string | null, ep: string, off: boolean) => {
  const m = raw || off ? null : store.listedHostBotsMeta(k)
  return raw || off ? raw : m?.source === src && m.epoch === ep ? (m.installationId ?? null) : null
}
const hostMeta = (s: Target, f: Feed) => {
  const [src, ep] = [hRead.botListSource(s.rpcClient), hRead.botListEpoch(s.rpcClient, s.exec, f)]
  return [src, s.installationId ?? null, ep] as const
}
const RESTORED_EPOCH = 'restored'
type ProjIn = readonly [readonly StagedBot[], PMap, Translate, Meta]
function projectHost(
  prev: StagedHost | undefined,
  s: Target,
  [bots, purposes, t, meta]: ProjIn,
  restored?: true
): StagedHost {
  const { hostLabel, server, client } = s
  const hostOffline = restored ? true : s.offline
  const sig = `${hostLabel}\0${hostOffline ? 1 : 0}\0${server ?? ''}\0${client ?? ''}\0${restored ? 1 : 0}`
  const same = prev?.bots === bots && prev.purposes === purposes && prev.t === t
  if (same && prev.sig === sig && prev.meta[1] === meta[1]) {
    return prev
  }
  const bdg = targets.deriveBotMentionHostBadge({ isRemoteHost: true, hostLabel, hostOffline })
  const scope = server ? { server } : client ? { client } : {}
  const extra = { ...scope, ...(bdg ? { hostLabel: bdg.label, hostOffline: bdg.offline } : {}) }
  const mentionBots = bots.map((b): MentionBot => {
    const p = purposes.get(b.id)
    const av: MobileBotAvatarSource =
      'avatar' in b
        ? mobileBotAvatarSource(b)
        : { kind: 'text', text: botFallback({ name: b.name, avatar: null }) }
    const row = { key: botHostKey(s.hostKey, b.id), id: b.id, name: b.name, paused: b.paused }
    const pObj = p ? { purpose: botTemplateText(p, t) } : {}
    return { ...row, avatar: av, own: false, ...pObj, ...extra }
  })
  const slice = { ...scope, byId: new Map(mentionBots.map((m) => [m.id, m])) }
  return {
    hostKey: s.hostKey,
    sig,
    meta,
    bots,
    purposes,
    t,
    mentionBots,
    slice,
    ...(restored ? { restored } : {})
  }
}
export const reprojectScope = (st: ReturnType<typeof emptyScope>, t: Translate) =>
  [...st.staged].reduce((ch, [k, p]) => {
    const s = st.byKey.get(k)
    const n = s ? projectHost(p, s, [p.bots, p.purposes, t, p.meta], p.restored) : p
    return n !== p ? (st.staged.set(k, n), true) : ch
  }, false)
function persistLiveOutboundBots(s: Target, inst: string, bots: readonly KeptMentionBot[]): void {
  const relayInst = s.installationId?.trim() || ''
  if (
    !s.offline &&
    s.server &&
    s.exec !== L &&
    relayInst &&
    relayInst === inst &&
    !store.listedHostBotsMeta(s.hostKey)?.incomplete
  ) {
    keepMentionBotListing(s.pairedHostId, s.exec, relayInst, bots)
  }
}
export function stageRestoredHost(
  staged: Staged,
  s: Target,
  feed: Feed,
  bots: readonly KeptMentionBot[],
  t: Translate
): boolean {
  if (!s.offline || !s.restorableOffline || !s.server || s.exec === L || !s.installationId) {
    return false
  }
  const [k, [src, inst]] = [s.hostKey, hostMeta(s, feed)]
  if (!inst || staged.has(k) || store.readListedHostBotsForSource(k, src, inst) !== undefined) {
    return false
  }
  if (bots.length === 0) {
    return false
  }
  staged.set(k, projectHost(undefined, s, [bots, NO_P, t, [src, inst, RESTORED_EPOCH]], true))
  return true
}
const readCachedHost = (staged: Staged, s: Target, feed: Feed, push = false, drop = false) => {
  const [k, [src, rawInst, ep]] = [s.hostKey, hostMeta(s, feed)]
  const [inst, rawPrev] = [verifiedInst(k, src, rawInst, ep, s.offline), staged.get(k)]
  const listed = store.readListedHostBotsForSource(k, src, inst)
  const wrongId = rawPrev && (rawPrev.meta[0] !== src || !inst || rawPrev.meta[1] !== inst)
  const unrestorable = Boolean(rawPrev?.restored && s.offline && !s.restorableOffline)
  const bad = Boolean(
    wrongId || unrestorable || (rawPrev && !s.offline && !listed && rawPrev.meta[2] === ep)
  )
  const prev = bad ? (void (drop && dropHost(staged, k)), undefined) : rawPrev
  const bots = s.offline
    ? prev?.restored && listed
      ? listed
      : (prev?.bots ?? listed)
    : curBots(k, src, inst, ep, push)
  const pMap = bad ? undefined : readP(k, src, inst, s.offline ? undefined : ep)
  const offP = prev?.purposes ?? pMap ?? NO_P
  const onP = bots?.length ? (pMap ?? (push ? prev?.purposes : undefined)) : NO_P
  return { k, src, inst, ep, bad, prev, bots, p: s.offline ? offP : onP }
}
export const hasCachedHost = (staged: Staged, s: Target, feed: Feed): boolean => {
  const { inst, prev, bots, p } = readCachedHost(staged, s, feed, true)
  return Boolean(prev || (inst && bots && p))
}
export function syncCachedHost(staged: Staged, s: Target, feed: Feed, t: Translate, push = false) {
  void (feed && s.exec !== L && hRead.botRelayFeeds.set(s.rpcClient, feed))
  const { k, src, inst, ep, bad, prev, bots, p } = readCachedHost(staged, s, feed, push, true)
  if (!bots || !p || !inst) {
    return { fetch: !s.offline, changed: bad, jobId: `${k}\0${src}\0${ep}` }
  }
  const useEp = s.offline ? (prev?.meta[2] ?? store.listedHostBotsEpoch(k) ?? ep) : ep
  const restored = s.offline && prev?.restored && bots === prev.bots ? (true as const) : undefined
  const next = projectHost(prev, s, [bots, p, t, [src, inst, useEp]], restored)
  if (!s.offline && !restored) {
    persistLiveOutboundBots(s, inst, bots)
  }
  return (staged.set(k, next), { fetch: false, changed: bad || next !== prev, jobId: '' })
}
type GetT = () => Translate
export async function fetchAndStageHost(st: Staged, s: Target, f: Feed, gT: GetT, w: BoolFn) {
  const [k, [src, rawInst, ep]] = [s.hostKey, hostMeta(s, f)]
  const run = async (): Promise<'staged' | 'flush' | 'empty' | 'skip'> => {
    let inst = verifiedInst(k, src, rawInst, ep, false)
    let bots = w() ? curBots(k, src, inst, ep) : undefined
    if (w() && !bots) {
      void (peerKeys.add(k), store.cancelPendingHostBotsEviction(k))
      const res = await hRead.readHostBots(s.rpcClient, k, undefined, w)
      if (w() && res.kind === 'no-capability' && st.get(k)?.restored) {
        return (dropHost(st, k), 'flush')
      }
      inst = res.kind === 'bots' ? verifiedInst(k, src, rawInst, ep, false) : null
      bots = inst ? curBots(k, src, inst, ep) : undefined
      if (w() && res.kind === 'bots' && (!inst || !bots)) {
        return (dropHost(st, k), 'flush')
      }
    }
    if (!w() || !bots || !inst) {
      return 'skip'
    }
    let p = bots.length ? readP(k, src, inst, ep) : NO_P
    if (!p) {
      try {
        const o = await botRoster.request(s.rpcClient, { withoutChats: true })
        if (w() && hRead.botListEpoch(s.rpcClient, s.exec, f) === ep) {
          const rows = botRoster.interpret(o).bots
          p = new Map(rows.flatMap((b) => (b.specialty ? [[b.id, b.specialty]] : [])))
          pCache.set(k, { map: p, at: Date.now(), m: [src, inst, ep] })
        }
      } catch {
        p = NO_P
      }
    }
    const [cur, prev] = [w() ? curBots(k, src, inst, ep, true) : undefined, st.get(k)]
    if (cur) {
      persistLiveOutboundBots(s, inst, cur)
    }
    const next = cur ? projectHost(prev, s, [cur, p ?? NO_P, gT(), [src, inst, ep]]) : null
    const emp = prev?.mentionBots.length ? 'flush' : 'empty'
    return next ? (st.set(k, next), next === prev ? 'empty' : cur?.length ? 'staged' : emp) : 'skip'
  }
  return (await lim.run(run, { wanted: w }).catch(() => undefined)) ?? 'skip'
}
type TopoArgs = readonly [
  RpcClient,
  RpcClient | null,
  string,
  string,
  string | null,
  string | null,
  (string | null)?
]
type TopoCtx = readonly [Feed, readonly string[], readonly Peer[], symbol | null]
type OnE = (targets: readonly Target[]) => void
export async function resolveCrossHostTopology(
  args: TopoArgs,
  ctx: TopoCtx,
  w: BoolFn,
  onE: OnE
): Promise<{ sources: Target[]; clients: readonly Target[] } | null> {
  const [client, dk, hostKey, id, env, inst, peerFp] = args
  const [feed, caps, others, rid] = ctx
  const localKey = hRead.hostBotsKey(id)
  if (!feed && !others.length) {
    return (crossHostReader(rid, [hostKey, localKey], []), { sources: [], clients: [] })
  }
  const dKeys = [hostKey, localKey, ...others.map((o) => hRead.hostBotsKey(o.hostId))]
  const isP = (k: string) => k !== hostKey && k !== localKey
  const onR = (k: string) =>
    void (store.cancelPendingHostBotsEviction(k) && isP(k) && peerKeys.add(k))
  const resv = (i: 0 | 1, ks: Keys) => addAll(rid ? readerKeys.get(rid)?.[i] : undefined, ks, onR)
  resv(0, dKeys)
  const up = dk?.getState() === 'connected'
  let [hosts, live] = [feed?.getAllSnapshot() ?? null, feed?.getAllSnapshot() !== null]
  if (!live && feed) {
    const last = feed.getLastReadSnapshot()
    const early =
      up && last?.length && env === null
        ? paired.buildRelayedServerTargets(id, dk, last, false, caps)
        : []
    void (early.length > 0 && onE(early))
    const res = up ? await lim.run(() => feed.readAll().catch(() => null), { wanted: w }) : null
    live = Array.isArray(res)
    hosts = Array.isArray(res) ? res : (feed.getLastReadSnapshot() ?? last)
  }
  if (live && up && Array.isArray(hosts)) {
    reconcileMentionListingsWithRelayHosts(id, hosts)
  }
  const srv = paired.buildRelayedServerTargets(id, dk, hosts, live && up, caps)
  const rKeys = srv.map((t) => t.hostKey)
  const snaps = new Map<string, paired.PairedServerHostSnapshot>()
  resv(1, rKeys)
  let [pairs, cat]: [Target[], ReadonlyMap<string, paired.PublicHostCatalogEntry>] = [[], new Map()]
  if (w() && (env !== null || others.length > 0)) {
    void (env === null && srv.length > 0 && onE(srv))
    cat = await paired.loadPublicHostCatalog().catch(() => new Map())
    pairs = paired.buildPairingTargets(id, dk, srv, others, cat, up)
    const locP = pairs.filter((t) => t.exec === L).map((t) => t.hostKey)
    resv(0, locP)
    const req = (t: Target) => paired.requestPairedServerHost(t, { wanted: w })
    await Promise.all((w() ? pairs.filter((t) => !t.offline) : []).map(req))
    for (const t of pairs) {
      const e = pStore.getEntry(t.hostKey)
      const ok = paired.isPairedSnapshotValid(t, e, !t.offline)
      void (ok && snaps.set(t.hostKey, { ...e, ...e.meta }))
    }
  }
  if (!w()) {
    return null
  }
  ;[...srv, ...pairs].forEach((t) => void (isP(t.hostKey) && peerKeys.add(t.hostKey)))
  crossHostReader(rid, dKeys, !feed || live || hosts !== null ? rKeys : undefined)
  const stInst = connectionHostStatus(client)?.status.hostDescriptor?.installationId
  const activeInstallId = inst ?? stInst ?? snaps.get(hostKey)?.read.installationId ?? null
  let clients: readonly Target[] = []
  const sources = paired.resolveMobileCrossHostSources({
    hostKey,
    pairedHostId: id,
    activeEnvId: env,
    activeInstallId,
    activePeerFingerprint: peerFp ?? null,
    serverTargets: srv,
    pairingTargets: pairs,
    snapshots: snaps,
    catalogById: cat,
    onClientSources: (c) => (clients = c)
  })
  return { sources, clients }
}
