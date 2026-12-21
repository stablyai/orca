// Bounded 4-slot cold-cache queue and projection helpers for mobile cross-host `@` mentions.
import type { QueryClient } from '@tanstack/react-query'
import { botTemplateText } from '../../../src/shared/bots/bot-template-text'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { Translate } from '../i18n/mobile-i18n'
import { hostQueryOptions, type HostQuery } from '../query/host-query'
import { hostQueryKey, type HostQueryParams } from '../query/host-query-key'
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
  let active = false
  let gen = 0
  const attempted = new Set<string>()
  const inFlight = new Set<string>()
  const pending = new Map<string, Job>()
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
        const g = gen
        const slot = `${g}\0${key}`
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
    active = next
    gen += 1
    pendingActive.v = null
    pending.clear()
    if (next) {
      attempted.clear()
    }
  }
  return { attempted, pending, pendingActive, pump, setActive }
}

const admit = (t: HostTarget, feed: RelayHostsFeed | null) =>
  `${t.hostKey}\0${botListSource(t.rpcClient)}\0${t.installationId ?? ''}\0${hostConnectionEpoch(t.rpcClient)}\0${feed && t.exec !== LOCAL_EXECUTION_HOST_ID ? (feed.getServerReturns(t.exec)?.count ?? 0) : 0}`

export function syncBoundedMentionQueue(
  q: BoundedMentionQueue,
  qc: QueryClient,
  feed: RelayHostsFeed | null,
  pairings: readonly HostTarget[],
  sources: readonly HostTarget[],
  lists: readonly (readonly PhoneBot[] | undefined)[],
  purposes: readonly HostTarget[],
  active?: { client: RpcClient; hostKey: string } | null
): void {
  const box: { d: Map<string, Job> | null } = { d: null }
  const add = (k: string, run: Job) => (box.d ??= new Map()).set(k, run)
  const actKey =
    active &&
    `a:${active.hostKey}\0${botListSource(active.client)}\0${hostConnectionEpoch(active.client)}`
  q.pendingActive.v =
    active && actKey && !q.attempted.has(actKey)
      ? [actKey, (w) => readHostBots(active.client, active.hostKey, undefined, w).then(() => {})]
      : null
  const enqueue = <T>(
    pre: string,
    targets: readonly HostTarget[],
    query: HostQuery<HostQueryParams, T>,
    inpOf: (t: HostTarget) => HostQueryParams,
    staleMs: (d: T) => number,
    ok?: (d: T, t: HostTarget) => boolean
  ) => {
    for (const s of targets) {
      if (s.offline) {
        continue
      }
      const inp = inpOf(s)
      const st = qc.getQueryState<T>(
        hostQueryKey(s.pairedHostId, query.family, { exec: s.exec }, inp)
      )
      const d = st?.data
      const ms = d !== undefined && (!ok || ok(d, s)) ? staleMs(d) : -1
      const suf =
        ms < 0
          ? 'cold'
          : st!.isInvalidated
            ? `inv:${st!.dataUpdateCount}`
            : ms === 0 || Date.now() - st!.dataUpdatedAt >= ms
              ? 'cold'
              : null
      if (suf) {
        add(`${pre}:${admit(s, feed)}:${suf}`, () =>
          qc
            .fetchQuery(hostQueryOptions(query, s.rpcClient, s.pairedHostId, { exec: s.exec }, inp))
            .then(() => {})
        )
      }
    }
  }
  enqueue(
    'p',
    pairings,
    pairedServerHostQuery,
    pairingInputOf,
    (d) => (d.complete ? 60_000 : 0),
    acceptPairing
  )
  sources.forEach((s, i) => {
    if (!s.offline && lists[i] === undefined) {
      add(`l:${admit(s, feed)}`, async (wanted) => {
        if (feed && s.exec !== LOCAL_EXECUTION_HOST_ID) {
          botRelayFeeds.set(s.rpcClient, feed)
        }
        await readHostBots(s.rpcClient, s.hostKey, undefined, wanted)
      })
    }
  })
  enqueue('r', purposes, botPurposesQuery, purposeInputOf, () => 60_000)
  const desired = box.d
  q.pending.forEach((_, k) => !desired?.has(k) && q.pending.delete(k))
  desired?.forEach((run, k) => !q.attempted.has(k) && !q.pending.has(k) && q.pending.set(k, run))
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
