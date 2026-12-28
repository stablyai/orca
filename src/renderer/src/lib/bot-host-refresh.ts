// Reads each bot host's list: one read out per host, a few paired servers at once, never a disconnected one.
import type { Bot } from '#shared/bot-types'
import { BotWorkIntroSchema } from '#shared/bots/settings/bot-work-intro'
import { reuseEqualJson } from '#shared/reuse-equal-json'
import type { BotsListAnswer } from '../../../shared/rpc-contract/bots-rpc-results'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  BOT_CATALOG_CHANGE_KINDS,
  doesBotNoticeAffectCatalog,
  readNumbers,
  type BotNeedsYouCounts
} from '../../../shared/bots/core/bot-change-scope'
import {
  createPairedHostReadLimiter,
  PAIRED_READS_AT_ONCE
} from '../../../shared/bots/hosts/paired-host-read-limiter'
import { onBotsChanged } from './bots-changed-window-event'
import {
  markBotsListFailed,
  publishBotNeedsYou,
  publishBots as publish,
  readBotHostState,
  readBotNeedsYouStaleAt,
  readHostBots,
  readLiveBotHostIds
} from './bot-catalog-snapshot'
import { botHostTarget } from './bot-hosts'
import {
  botHostGeneration,
  botHostLinkReadCurrent,
  noteBotHostLinkRead,
  sendBotHostLinkRead
} from './bot-host-link-read'

// Undefined marks an edit in progress. A completed hold has no saved fields to protect.
type HostEdit = { fields: readonly string[]; saved?: Bot | false }

type HostRefresh = {
  confirmedGeneration?: number
  updates: { generation: number; pending: Set<HostEdit> } | null
  reading: Promise<void> | null
  queued: Promise<void> | null
  // Reads the list again as the next counted Needs you item goes stale, so its count drops.
  staleTimer: ReturnType<typeof setTimeout> | null
}
// Per host, so a burst of changes on one host never re-reads another.
const hostRefreshes = new Map<ExecutionHostId, HostRefresh>()

function hostRefresh(hostId: ExecutionHostId): HostRefresh {
  let entry = hostRefreshes.get(hostId)
  if (!entry) {
    entry = { updates: null, reading: null, queued: null, staleTimer: null }
    hostRefreshes.set(hostId, entry)
  }
  return entry
}

// A connected server that never answers gives up its slot, so it can't hold the others' reads.
export const BOTS_LIST_TIMEOUT_MS = 30_000
const pairedReadLimiter = createPairedHostReadLimiter(PAIRED_READS_AT_ONCE)
const withPairedReadSlot = <T>(read: () => Promise<T>): Promise<T> => pairedReadLimiter.run(read)

// A delayed reply may include a specialty another window already changed or withdrew.
export function withNewerSpecialty(current: Bot, confirmed: Bot): Bot {
  if (
    confirmed.sharedSpecialtyRevision === undefined ||
    current.id !== confirmed.id ||
    current.createdAt !== confirmed.createdAt ||
    (current.sharedSpecialtyRevision ?? 0) >= confirmed.sharedSpecialtyRevision
  ) {
    return current
  }
  const next = { ...current, sharedSpecialtyRevision: confirmed.sharedSpecialtyRevision }
  if (confirmed.sharedSpecialty) {
    next.sharedSpecialty = confirmed.sharedSpecialty
  } else {
    delete next.sharedSpecialty
  }
  return next
}

// Only specialties are independently versioned. Keep membership, order and other edits from bots.
function withNewerSpecialties(bots: readonly Bot[], confirmed: readonly Bot[]): readonly Bot[] {
  let byId: Map<string, Bot> | undefined
  let merged: Bot[] | undefined
  for (let index = 0; index < bots.length; index++) {
    const current = bots[index]
    let bot: Bot | undefined = confirmed[index]
    if (bot?.id !== current.id) {
      byId ??= new Map(confirmed.map((entry) => [entry.id, entry]))
      bot = byId.get(current.id)
    }
    const next = bot ? withNewerSpecialty(current, bot) : current
    if (next === current) {
      continue
    }
    merged ??= bots.slice()
    merged[index] = next
  }
  return merged ?? bots
}

export function publishConfirmedSpecialties(
  hostId: ExecutionHostId,
  generation: number,
  bots: readonly Bot[]
): void {
  if (readBotHostState(hostId) !== 'live' || generation !== botHostGeneration(hostId)) {
    return
  }
  const listed = readHostBots(hostId)
  const merged = withNewerSpecialties(listed, bots)
  if (merged !== listed) {
    hostRefresh(hostId).confirmedGeneration = generation
    publish(merged, undefined, hostId)
  }
}

// An update answers with the whole bot, including unrelated fields that another
// window may since have changed. Protect only this edit, never that older snapshot.
function includesEdit(bots: readonly Bot[], { saved, fields }: HostEdit): boolean {
  if (!saved) {
    return saved === false
  }
  const listed = bots.find((entry) => entry.id === saved.id)
  if (!listed || listed.createdAt !== saved.createdAt) {
    return true
  }
  if (fields.includes('sharedSpecialty')) {
    return (listed.sharedSpecialtyRevision ?? 0) >= (saved.sharedSpecialtyRevision ?? 0)
  }
  if (listed.updatedAt > saved.updatedAt) {
    return true
  }
  const read: Record<string, unknown> = listed
  const written: Record<string, unknown> = saved
  return fields.every((field) => reuseEqualJson(written[field], read[field]) === written[field])
}

async function readBotHost(hostId: ExecutionHostId, state: HostRefresh): Promise<void> {
  // A disconnected server keeps its last read; it reads again once it is back.
  if (readBotHostState(hostId) !== 'live') {
    return
  }
  const ticket = sendBotHostLinkRead(hostId)
  const updates = state.updates
  const pending = updates?.generation === ticket.generation ? [...updates.pending] : []
  try {
    const read = (): Promise<BotsListAnswer> =>
      callRuntimeRpc(botHostTarget(hostId), 'bots.list', undefined, {
        timeoutMs: BOTS_LIST_TIMEOUT_MS
      })
    const result = await (hostId === LOCAL_EXECUTION_HOST_ID ? read() : withPairedReadSlot(read))
    // For an older list only independently versioned specialties are safe.
    if (state.updates !== updates || !pending.every((edit) => includesEdit(result.bots, edit))) {
      publishConfirmedSpecialties(hostId, ticket.generation, result.bots)
      return
    }
    if (readBotHostState(hostId) !== 'live' || !botHostLinkReadCurrent(hostId, ticket)) {
      return
    }
    const bots =
      state.confirmedGeneration === ticket.generation
        ? withNewerSpecialties(result.bots, readHostBots(hostId))
        : result.bots
    state.confirmedGeneration = ticket.generation
    publish(
      bots,
      {
        threadReplies: result.threadReplies === true,
        webhooks: result.webhooks,
        waits: result.waits,
        pairedServerAskBotIds: Array.isArray(result.pairedServerAskBotIds)
          ? result.pairedServerAskBotIds.filter((id): id is string => typeof id === 'string')
          : undefined,
        needsYou: result.needsYou,
        needsYouAt: result.needsYouAt,
        needsYouStaleInMs: result.needsYouStaleInMs,
        needsYouOthersLast: readNumbers(result.needsYouOthersLast),
        connectorNeedsSignIn: result.connectorNeedsSignIn,
        connectorStatus: result.connectorStatus,
        workIntro: BotWorkIntroSchema.safeParse(result.workIntro).data
      },
      hostId
    )
    noteBotHostLinkRead(hostId, true, ticket)
    readWhenNeedsYouGoesStale(hostId, state)
  } catch (error) {
    // A failure from before the host came back says nothing of its list now; its re-read follows.
    if (!botHostLinkReadCurrent(hostId, ticket)) {
      return
    }
    noteBotHostLinkRead(hostId, false, ticket)
    markBotsListFailed(hostId)
    console.error('Failed to list bots:', error)
  }
}

// setTimeout's longest wait; a later stale time waits again from there.
const MAX_TIMER_MS = 2 ** 31 - 1
// The host counts with its own clock, so the read waits a little past the item's stale time.
const STALE_READ_MARGIN_MS = 1000

function readWhenNeedsYouGoesStale(hostId: ExecutionHostId, state: HostRefresh): void {
  if (state.staleTimer) {
    clearTimeout(state.staleTimer)
    state.staleTimer = null
  }
  const staleAt = readBotNeedsYouStaleAt(hostId)
  if (staleAt === undefined) {
    return
  }
  const wait = Math.min(Math.max(staleAt - Date.now(), 0) + STALE_READ_MARGIN_MS, MAX_TIMER_MS)
  state.staleTimer = setTimeout(() => {
    state.staleTimer = null
    void refreshBotHost(hostId)
  }, wait)
}

/** Re-reads a host's list on its notices. An items notice carries the host's Needs you counts, so it
 *  reads nothing; an older host's, or a shared agent's (whose counts are the owner's), reads the list. */
export function followBotHostNotices(): () => void {
  return onBotsChanged(
    (hostId, scope) => {
      if (scope?.needsYou && !doesBotNoticeAffectCatalog(scope)) {
        applyBotNeedsYou(hostId, scope.needsYou)
      } else {
        void refreshBotHost(hostId)
      }
    },
    undefined,
    { kinds: [...BOT_CATALOG_CHANGE_KINDS, 'items'] }
  )
}

function applyBotNeedsYou(hostId: ExecutionHostId, needsYou: BotNeedsYouCounts): void {
  publishBotNeedsYou(hostId, needsYou)
  readWhenNeedsYouGoesStale(hostId, hostRefresh(hostId))
}

/**
 * Re-reads one host's bots. One read per host is out at a time; every ask while it is out
 * shares one more read after it, so a burst of changes costs at most two.
 */
export function refreshBotHost(hostId: ExecutionHostId): Promise<void> {
  const state = hostRefresh(hostId)
  if (!state.reading) {
    state.reading = readBotHost(hostId, state).finally(() => {
      state.reading = null
    })
    return state.reading
  }
  state.queued ??= state.reading.then(() => {
    state.queued = null
    return refreshBotHost(hostId)
  })
  return state.queued
}

/** Re-reads every connected host's bots. */
export async function refreshBots(): Promise<void> {
  await Promise.all(readLiveBotHostIds().map((hostId) => refreshBotHost(hostId)))
}

/** Holds the host's reads back while an edit is out; the returned end re-reads once the last one lands. */
export function beginBotHostUpdate(
  hostId: ExecutionHostId,
  fields: readonly string[] = []
): (saved?: Bot | false) => Promise<void> {
  const state = hostRefresh(hostId)
  const generation = botHostGeneration(hostId)
  // Invalidate reads sent before this edit. Only wait for edits on this connection.
  const pending =
    state.updates?.generation === generation ? state.updates.pending : new Set<HostEdit>()
  const edit: HostEdit = { fields }
  pending.add(edit)
  state.updates = { generation, pending }
  return async (saved) => {
    edit.saved = saved ?? false
    pending.delete(edit)
    if (pending.size === 0 && generation === botHostGeneration(hostId)) {
      await refreshBotHost(hostId)
    }
  }
}
