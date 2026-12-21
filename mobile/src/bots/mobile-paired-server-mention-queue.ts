// Bounded 4-slot cold-cache queue and projection helpers for mobile cross-host `@` mentions.
import type { QueryClient } from '@tanstack/react-query'
import { botTemplateText } from '../../../src/shared/bots/bot-template-text'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { Translate } from '../i18n/mobile-i18n'
import { hostQueryOptions, type HostQuery } from '../query/host-query'
import { hostQueryKey, type HostQueryKey, type HostQueryParams } from '../query/host-query-key'
import { hostConnectionEpoch } from '../query/host-status-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RelayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import type { PhoneBot } from './host-bots-operations'
import { botClientId, botListSource, botRelayFeeds, readHostBots } from './host-bots-read'
import {
  pairedServerHostQuery,
  type HostTarget,
  type PairedServerHostSnapshot
} from './paired-server-host-query'
import { botPurposesQuery } from './use-bot-purposes'
import type { MentionBot } from '../session/native-chat/composer/menus/use-mobile-native-chat-mention-bots'

const EMPTY: readonly never[] = []
type Job = (wanted: () => boolean) => Promise<void>
export type BoundedMentionQueue = ReturnType<typeof createBoundedMentionQueue>

export const pairingInputOf = (t: HostTarget): HostQueryParams => ({
  sourceId: botClientId(t.rpcClient),
  installId: t.installationId ?? null
})
export const acceptPairing = (d: PairedServerHostSnapshot, t: HostTarget) =>
  d.sourceId === botClientId(t.rpcClient) &&
  (!t.installationId || d.read.installationId === t.installationId)
export const purposeInputOf = (t: HostTarget): HostQueryParams =>
  t.installationId
    ? { clientId: botClientId(t.rpcClient), installId: t.installationId }
    : { clientId: botClientId(t.rpcClient) }

export function createBoundedMentionQueue() {
  let [active, gen] = [false, 0]
  const [attempted, inFlight] = [new Set<string>(), new Set<string>()]
  const [listEpochByKey, pending] = [new Map<string, string>(), new Map<string, Job>()]
  const pendingActive: { v: [string, Job] | null } = { v: null }
  const pump = () => {
    while (active && inFlight.size < 4 && (pendingActive.v || pending.size > 0)) {
      const [key, run] = pendingActive.v ?? pending.entries().next().value!
      if (!pendingActive.v) {
        pending.delete(key)
      }
      pendingActive.v = null
      if (!attempted.has(key)) {
        attempted.add(key)
        const [g, slot] = [gen, `${gen}\0${key}`]
        inFlight.add(slot)
        void run(() => active && gen === g)
          .catch(() => {})
          .finally(() => {
            inFlight.delete(slot)
            pump()
          })
      }
    }
  }
  const setActive = (next: boolean) => {
    ;[active, gen, pendingActive.v] = [next, gen + 1, null]
    pending.clear()
    if (next) {
      attempted.clear()
    }
  }
  return { attempted, listEpochByKey, pending, pendingActive, pump, setActive }
}

const admit = (t: HostTarget, feed: RelayHostsFeed | null) =>
  `${t.hostKey}\0${botListSource(t.rpcClient)}\0${t.installationId ?? ''}\0${hostConnectionEpoch(t.rpcClient)}\0${feed && t.exec !== LOCAL_EXECUTION_HOST_ID ? (feed.getServerReturns(t.exec)?.count ?? 0) : 0}`
const pairStale = (d: PairedServerHostSnapshot) => (d.complete ? 60_000 : 0)
const fixedStale = () => 60_000

export function syncBoundedMentionQueue(
  q: BoundedMentionQueue,
  qc: QueryClient,
  feed: RelayHostsFeed | null,
  pairings: readonly HostTarget[],
  sources: readonly HostTarget[],
  lists: readonly (readonly PhoneBot[] | undefined)[],
  purposes: readonly HostTarget[],
  active?: {
    client: RpcClient
    hostKey: string
    pid: string
    exec: ExecutionHostId
    list: boolean
  } | null
): void {
  const box: { d: Map<string, Job> | null } = { d: null }
  const add = (k: string, run: Job) => (box.d ??= new Map()).set(k, run)
  const need = <T>(k: HostQueryKey, msOf: (d: T) => number, ok?: (d: T) => boolean) => {
    const st = qc.getQueryState<T>(k)
    const ms = st?.data !== undefined && (!ok || ok(st.data)) ? msOf(st.data) : -1
    if (st?.fetchStatus === 'fetching') {
      return null
    }
    return ms < 0
      ? 'cold'
      : st!.isInvalidated
        ? `inv:${st!.dataUpdateCount}`
        : ms === 0 || Date.now() - st!.dataUpdatedAt >= ms
          ? 'cold'
          : null
  }
  let nextAct: [string, Job] | null = null
  if (active) {
    const { client, hostKey, pid, exec, list } = active
    const base = `${hostKey}\0${botListSource(client)}\0${hostConnectionEpoch(client)}`
    if (list) {
      nextAct = [`a:${base}`, (w) => readHostBots(client, hostKey, undefined, w).then(() => {})]
    } else {
      const inp = { clientId: botClientId(client) }
      const suf = need(hostQueryKey(pid, botPurposesQuery.family, { exec }, inp), fixedStale)
      if (suf) {
        const o = () => hostQueryOptions(botPurposesQuery, client, pid, { exec }, inp)
        nextAct = [`ar:${base}:${suf}`, () => qc.fetchQuery(o()).then(() => {})]
      }
    }
  }
  q.pendingActive.v = nextAct && !q.attempted.has(nextAct[0]) ? nextAct : null
  const enqueue = <T>(
    pre: string,
    targets: readonly HostTarget[],
    query: HostQuery<HostQueryParams, T>,
    inpOf: (t: HostTarget) => HostQueryParams,
    msOf: (d: T) => number,
    ok?: (d: T, t: HostTarget) => boolean
  ) => {
    for (const s of targets) {
      if (s.offline) {
        continue
      }
      const inp = inpOf(s)
      const qk = hostQueryKey(s.pairedHostId, query.family, { exec: s.exec }, inp)
      const suf = need(qk, msOf, ok && ((d) => ok(d, s)))
      if (suf) {
        const o = () => hostQueryOptions(query, s.rpcClient, s.pairedHostId, { exec: s.exec }, inp)
        add(`${pre}:${admit(s, feed)}:${suf}`, () => qc.fetchQuery(o()).then(() => {}))
      }
    }
  }
  enqueue('p', pairings, pairedServerHostQuery, pairingInputOf, pairStale, acceptPairing)
  sources.forEach((s, i) => {
    const [ep, prev] = [s.offline ? '' : admit(s, feed), q.listEpochByKey.get(s.hostKey)]
    if (s.offline) {
      if (lists[i] !== undefined && prev === undefined) {
        q.listEpochByKey.set(s.hostKey, '')
      }
    } else if (lists[i] === undefined || (prev !== undefined && prev !== ep)) {
      add(`l:${ep}`, async (w) => {
        if (feed && s.exec !== LOCAL_EXECUTION_HOST_ID) {
          botRelayFeeds.set(s.rpcClient, feed)
        }
        if ((await readHostBots(s.rpcClient, s.hostKey, undefined, w)).kind === 'bots') {
          q.listEpochByKey.set(s.hostKey, ep)
        }
      })
    } else if (prev === undefined) {
      q.listEpochByKey.set(s.hostKey, ep)
    }
  })
  enqueue('r', purposes, botPurposesQuery, purposeInputOf, fixedStale)
  q.pending.forEach((_, k) => !box.d?.has(k) && q.pending.delete(k))
  box.d?.forEach((run, k) => !q.attempted.has(k) && !q.pending.has(k) && q.pending.set(k, run))
  q.pump()
}

export function projectRemoteMentionBots(
  sources: readonly HostTarget[],
  lists: readonly (readonly PhoneBot[] | undefined)[],
  purposesByHost: ReadonlyMap<string, ReadonlyMap<string, string>>,
  t: Translate
): readonly MentionBot[] {
  const out: MentionBot[] = []
  sources.forEach((s, i) => {
    const pMap = lists[i]?.length ? purposesByHost.get(s.hostKey) : undefined
    for (const b of lists[i] ?? EMPTY) {
      const saved = pMap?.get(b.id)
      out.push({
        key: `${s.hostKey}\0${b.id}`,
        id: b.id,
        name: b.name,
        avatar: mobileBotAvatarSource(b),
        paused: b.paused,
        own: false,
        hostLabel: s.hostLabel,
        ...(s.server && { server: s.server }),
        ...(s.client && { client: s.client }),
        ...(s.offline && { hostOffline: true }),
        ...(saved && { purpose: botTemplateText(saved, t) })
      })
    }
  })
  return out.length ? out : EMPTY
}
