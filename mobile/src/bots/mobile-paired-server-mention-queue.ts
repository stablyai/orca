// Bounded 4-slot cold-cache queue and projection helpers for mobile cross-host `@` mentions.
import type { QueryClient } from '@tanstack/react-query'
import { botTemplateText } from '../../../src/shared/bots/bot-template-text'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { Translate } from '../i18n/mobile-i18n'
import { hostQueryOptions, type HostQuery } from '../query/host-query'
import { hostQueryKey, type HostQueryParams } from '../query/host-query-key'
import { hostConnectionEpoch } from '../query/host-status-query'
import type { RelayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import type { PhoneBot } from './host-bots-operations'
import { botClientId, botListSource, botRelayFeeds, readHostBots } from './host-bots-read'
import { pairedServerHostQuery, type HostTarget } from './paired-server-host-query'
import { botPurposesQuery } from './use-bot-purposes'
import type { MentionBot } from '../session/native-chat/composer/menus/use-mobile-native-chat-mention-bots'

const MAX_CONCURRENT = 4
const EMPTY_LIST: readonly never[] = []
const EMPTY_INPUT: Record<string, never> = {}
export const pairingInputOf = () => EMPTY_INPUT
export const purposeInputOf = (t: HostTarget) => ({ clientId: botClientId(t.rpcClient) })

type QueueJob = (wanted: () => boolean) => Promise<void>
export type BoundedMentionQueue = {
  active: boolean
  openGen: number
  attempted: Set<string>
  inFlight: Set<string>
  pending: Map<string, QueueJob>
  pump: () => void
}

export function createBoundedMentionQueue(): BoundedMentionQueue {
  const q: BoundedMentionQueue = {
    active: false,
    openGen: 0,
    attempted: new Set(),
    inFlight: new Set(),
    pending: new Map(),
    pump: () => {
      while (q.active && q.inFlight.size < MAX_CONCURRENT && q.pending.size > 0) {
        const [key, run] = q.pending.entries().next().value!
        q.pending.delete(key)
        if (q.attempted.has(key)) {
          continue
        }
        q.attempted.add(key)
        const gen = q.openGen
        const slot = `${gen}\0${key}`
        q.inFlight.add(slot)
        void run(() => q.active && q.openGen === gen)
          .catch(() => {})
          .finally(() => {
            q.inFlight.delete(slot)
            q.pump()
          })
      }
    }
  }
  return q
}

const admissionId = (t: HostTarget, feed: RelayHostsFeed | null) => {
  const ret =
    feed && t.exec !== LOCAL_EXECUTION_HOST_ID ? (feed.getServerReturns(t.exec)?.count ?? 0) : 0
  return `${t.hostKey}\0${botListSource(t.rpcClient)}\0${t.installationId ?? ''}\0${hostConnectionEpoch(t.rpcClient)}\0${ret}`
}

function enqueueQueryJobs<TInput extends HostQueryParams, TData>(
  desired: Map<string, QueueJob>,
  qc: QueryClient,
  feed: RelayHostsFeed | null,
  prefix: string,
  targets: readonly HostTarget[],
  query: HostQuery<TInput, TData>,
  inputOf: (t: HostTarget) => TInput,
  staleMs: (data: TData | undefined) => number
): void {
  for (const s of targets) {
    if (s.offline) {
      continue
    }
    const inp = inputOf(s)
    const st = qc.getQueryState<TData>(
      hostQueryKey(s.pairedHostId, query.family, { exec: s.exec }, inp)
    )
    const suf =
      !st || st.data === undefined
        ? 'cold'
        : st.isInvalidated
          ? `inv:${st.dataUpdateCount}`
          : staleMs(st.data) <= 0 || Date.now() - st.dataUpdatedAt >= staleMs(st.data)
            ? 'cold'
            : null
    if (suf) {
      desired.set(`${prefix}:${admissionId(s, feed)}:${suf}`, () =>
        qc
          .fetchQuery(hostQueryOptions(query, s.rpcClient, s.pairedHostId, { exec: s.exec }, inp))
          .then(() => {})
      )
    }
  }
}

export function syncBoundedMentionQueue(
  q: BoundedMentionQueue,
  p: {
    qc: QueryClient
    feed: RelayHostsFeed | null
    pairingTargets: readonly HostTarget[]
    remoteSources: readonly HostTarget[]
    remoteLists: readonly (readonly PhoneBot[] | undefined)[]
    purposeTargets: readonly HostTarget[]
  }
): void {
  const desired = new Map<string, QueueJob>()
  enqueueQueryJobs(
    desired,
    p.qc,
    p.feed,
    'p',
    p.pairingTargets,
    pairedServerHostQuery,
    pairingInputOf,
    (d) => (d?.complete ? 60_000 : 0)
  )
  for (let i = 0; i < p.remoteSources.length; i++) {
    const s = p.remoteSources[i]!
    if (!s.offline && p.remoteLists[i] === undefined) {
      desired.set(`l:${admissionId(s, p.feed)}`, async (wanted) => {
        if (p.feed && s.exec !== LOCAL_EXECUTION_HOST_ID) {
          botRelayFeeds.set(s.rpcClient, p.feed)
        }
        await readHostBots(s.rpcClient, s.hostKey, undefined, wanted)
      })
    }
  }
  enqueueQueryJobs(
    desired,
    p.qc,
    p.feed,
    'r',
    p.purposeTargets,
    botPurposesQuery,
    purposeInputOf,
    () => 60_000
  )
  for (const k of q.pending.keys()) {
    if (!desired.has(k)) {
      q.pending.delete(k)
    }
  }
  for (const [k, run] of desired) {
    if (!q.attempted.has(k) && !q.pending.has(k)) {
      q.pending.set(k, run)
    }
  }
  q.pump()
}

export function projectRemoteMentionBots(
  sources: readonly HostTarget[],
  lists: readonly (readonly PhoneBot[] | undefined)[],
  purposesByHost: ReadonlyMap<string, ReadonlyMap<string, string>>,
  t: Translate
): readonly MentionBot[] {
  if (!sources.length) {
    return EMPTY_LIST
  }
  const out: MentionBot[] = []
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i]!
    const list = lists[i]
    if (!list?.length) {
      continue
    }
    const purposes = purposesByHost.get(s.hostKey)
    for (const b of list) {
      const saved = purposes?.get(b.id)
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
  }
  return out.length ? out : EMPTY_LIST
}

export const mentionListSignature = (list: readonly MentionBot[]) =>
  list
    .map((b) =>
      JSON.stringify([
        b.key,
        b.name,
        b.paused,
        b.purpose,
        b.server,
        b.client,
        b.hostLabel,
        b.hostOffline,
        b.avatar
      ])
    )
    .join('\n')
