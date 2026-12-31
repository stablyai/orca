// Read only connected hosts, a few paired servers at once. A fresh ask supersedes a retry.
import { BotWorkIntroSchema } from '#shared/bots/settings/bot-work-intro'
import type { BotsListAnswer } from '../../../shared/rpc-contract/bots-rpc-results'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeRpcErrorData } from '@/runtime/rpc/calls/runtime-rpc-result'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { isBotViewOnlyRefusal } from '#shared/bots/sharing/bot-share-role'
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
  readLiveBotHostIds
} from './bot-catalog-snapshot'
import { createBotReadRetry } from './bot-read-retry'
import { botHostTarget } from './bot-hosts'
import {
  botHostLinkReadCurrent,
  noteBotHostLinkRead,
  sendBotHostLinkRead
} from './bot-host-link-read'
import { publishViewOnlyRow, readBotSharePage } from './view-only-bot-row'

type HostRefresh = {
  updatesInFlight: number
  // Bumped as each update starts, so a read sent before it never lands after it.
  edits: number
  reading: Promise<void> | null
  queued: Promise<void> | null
  // Reads the list again as the next counted Needs you item goes stale, so its count drops.
  staleTimer: ReturnType<typeof setTimeout> | null
  retry: ReturnType<typeof createBotReadRetry>
}
// Per host, so a burst of changes on one host never re-reads another.
const hostRefreshes = new Map<ExecutionHostId, HostRefresh>()

function hostRefresh(hostId: ExecutionHostId): HostRefresh {
  let entry = hostRefreshes.get(hostId)
  if (!entry) {
    entry = {
      updatesInFlight: 0,
      edits: 0,
      reading: null,
      queued: null,
      staleTimer: null,
      retry: createBotReadRetry(hostId, 'list')
    }
    hostRefreshes.set(hostId, entry)
  }
  return entry
}

// A connected server that never answers gives up its slot, so it can't hold the others' reads.
export const BOTS_LIST_TIMEOUT_MS = 30_000
const pairedReadLimiter = createPairedHostReadLimiter(PAIRED_READS_AT_ONCE)
const runningRetries = new Map<AbortController, AbortSignal>()

// An aborted call is already releasing its slot. Keep the oldest retries that still fit.
function yieldToForeground(): void {
  const keep = runningRetries.size - pairedReadLimiter.pendingPriority()
  let active = 0
  for (const [slot, signal] of runningRetries) {
    if (!signal.aborted && ++active > keep) {
      slot.abort()
    }
  }
}

async function readBotHost(
  hostId: ExecutionHostId,
  state: HostRefresh,
  retrySignal?: AbortSignal
): Promise<void> {
  // A disconnected server keeps its last read; it reads again once it is back.
  if (readBotHostState(hostId) !== 'live') {
    return
  }
  const edits = state.edits
  const ticket = sendBotHostLinkRead(hostId)
  const current = (): boolean => !retrySignal?.aborted && botHostLinkReadCurrent(hostId, ticket)
  // The host can disconnect or be edited while this read waits for a slot.
  const sendable = (): boolean =>
    state.edits === edits && readBotHostState(hostId) === 'live' && current()
  let slot: AbortController | undefined
  let signal = retrySignal
  if (retrySignal) {
    slot = new AbortController()
    signal = AbortSignal.any([retrySignal, slot.signal])
    runningRetries.set(slot, signal)
  }
  try {
    const read = (): Promise<BotsListAnswer> =>
      callRuntimeRpc(botHostTarget(hostId), 'bots.list', undefined, {
        timeoutMs: BOTS_LIST_TIMEOUT_MS,
        ...(signal ? { background: true, signal } : {})
      })
    // Background retries already hold a slot.
    const foreground = hostId !== LOCAL_EXECUTION_HOST_ID && !retrySignal
    const request = foreground
      ? pairedReadLimiter.run(read, { priority: true, wanted: sendable })
      : read()
    if (foreground && pairedReadLimiter.pendingPriority()) {
      // Let a slot handed off in this turn reach its next reader first.
      queueMicrotask(yieldToForeground)
    }
    const result = await request
    if (
      !result ||
      state.updatesInFlight > 0 ||
      state.edits !== edits ||
      readBotHostState(hostId) === null ||
      !current()
    ) {
      return
    }
    state.retry.reset()
    publish(
      result.bots,
      {
        threadReplies: result.threadReplies === true,
        webhooks: result.webhooks,
        // The host says `teams` once its Orca Cloud answered; before that, a missing `teamsEvents` says nothing.
        ...(typeof result.teams === 'boolean' ? { teamsEvents: result.teamsEvents === true } : {}),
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
  } catch (listError) {
    if (!current()) {
      return
    }
    let error: unknown = listError
    // This person may only view the agent: its page is all its host answers.
    const viewed = isBotViewOnlyRefusal(runtimeRpcErrorData(error)) ? sharedBotHostOf(hostId) : null
    if (viewed) {
      const read = await readBotSharePage({ hostId, id: viewed.botId }, { signal }).then(
        (page) => ({ page }),
        (pageError: unknown) => ({ page: null, pageError })
      )
      if (!current() || readBotHostState(hostId) === null) {
        return
      }
      publishViewOnlyRow(hostId, read.page)
      if (read.page) {
        state.retry.reset()
        noteBotHostLinkRead(hostId, true, ticket)
        return
      }
      // The row stands on what is known; the page is read again as a failed list is.
      error = read.pageError
    }
    if (!slot?.signal.aborted) {
      noteBotHostLinkRead(hostId, false, ticket)
      markBotsListFailed(hostId)
      console.error('Failed to list bots:', error)
    }
    if (state.updatesInFlight || !sendable()) {
      return
    }
    // Yielded attempts use the next backoff. A new ask for this host cancels the series.
    state.retry.schedule(error, (ready, signal) =>
      pairedReadLimiter.run(() => readBotHost(hostId, state, signal), {
        wanted: () => !state.reading && !state.queued && sendable() && ready()
      })
    )
  } finally {
    if (slot) {
      runningRetries.delete(slot)
    }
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
 * Every ask during a foreground read shares one more read after it,
 * so a burst of changes costs at most two.
 */
export function refreshBotHost(hostId: ExecutionHostId): Promise<void> {
  const state = hostRefresh(hostId)
  state.retry.reset()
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
export function beginBotHostUpdate(hostId: ExecutionHostId): () => Promise<void> {
  const state = hostRefresh(hostId)
  state.retry.reset()
  state.updatesInFlight += 1
  state.edits += 1
  return async () => {
    state.updatesInFlight -= 1
    if (state.updatesInFlight === 0) {
      await refreshBotHost(hostId)
    }
  }
}
