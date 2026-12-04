import type { AppState } from '@/store/types'
import {
  journalCacheKey,
  readJournalWindowSnapshot,
  saveJournalWindow
} from './structured-session-journal-cache'
import { isAgentJournalCursor } from '../../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentProviderSessionMetadata } from '../../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  AGENT_SESSION_INITIAL_HISTORY_LIMIT,
  type AgentSessionHistoryResult
} from '../../../../../../../shared/agent-session/agent-session-wire'
import {
  oldestStructuredAgentSessionCursor,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { NATIVE_CHAT_INITIAL_LIMIT } from '../../../viewport/history/native-chat-pagination'
import { OLDER_PAGE_ANCHOR_ATTEMPTS } from './structured-agent-session-older-page-read'

function countsTowardInitialHistory(item: AgentJournalRenderItem): boolean {
  return item.body.kind !== 'status' || !item.body.providerFrame
}

export function createStructuredAgentSessionReadHydrate({
  target,
  sessionId,
  getState,
  apply,
  setProviderSession
}: {
  target: RuntimeClientTarget | null
  sessionId: string
  getState: () => StructuredAgentSessionState
  apply: (action: StructuredAgentSessionAction) => void
  setProviderSession: (providerSession: AgentProviderSessionMetadata | undefined) => void
}) {
  const hydrate = async (shouldStop: () => boolean): Promise<void> => {
    if (!target) {
      return
    }
    const result = await callStructuredAgentSession<AgentSessionHistoryResult>(
      target,
      'agentSession.history',
      { sessionId, direction: 'tail', limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT }
    )
    if (shouldStop()) {
      return
    }
    setProviderSession(result.providerSession)
    if (!result.ok) {
      if (shouldStop()) {
        return
      }
      apply({
        type: 'event',
        event: {
          type: 'reset',
          sessionId,
          reset: result.reset,
          page: result.page,
          fence: result.fence ?? 0
        }
      })
      return
    }
    if (shouldStop()) {
      return
    }
    apply({ type: 'history-page', page: result.page })
    if (shouldStop()) {
      return
    }
    const hostReportsWholeJournalState =
      result.page.latestTurn !== undefined || result.page.working !== undefined
    if (hostReportsWholeJournalState) {
      // Load at most one extra page only when the tail held only provider-frame status rows; older turns page on demand.
      const restored = getState().items.filter(countsTowardInitialHistory).length
      if (restored === 0 && getState().hasOlder) {
        const oldest = oldestStructuredAgentSessionCursor(getState())
        if (!oldest || shouldStop()) {
          return
        }
        const older = await callStructuredAgentSession<AgentSessionHistoryResult>(
          target,
          'agentSession.history',
          {
            sessionId,
            direction: 'before',
            cursor: oldest,
            limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT
          }
        )
        if (
          shouldStop() ||
          !older.ok ||
          older.page.window.oldest?.sequence === oldest.sequence ||
          oldestStructuredAgentSessionCursor(getState())?.sequence !== oldest.sequence
        ) {
          return
        }
        apply({ type: 'older-page', requestedCursor: oldest, page: older.page })
      }
      return
    }
    // Older hosts omit whole-journal turn/working fields; preserve the 300-row fallback so Stop/Working stay accurate.
    let restored = getState().items.filter(countsTowardInitialHistory).length
    let anchorSlides = 0
    while (getState().hasOlder && restored < NATIVE_CHAT_INITIAL_LIMIT) {
      const oldest = oldestStructuredAgentSessionCursor(getState())
      if (!oldest || shouldStop()) {
        break
      }
      const missing = NATIVE_CHAT_INITIAL_LIMIT - restored
      const older = await callStructuredAgentSession<AgentSessionHistoryResult>(
        target,
        'agentSession.history',
        {
          sessionId,
          direction: 'before',
          cursor: oldest,
          limit: Math.min(AGENT_SESSION_HISTORY_MAX_LIMIT, missing)
        }
      )
      if (shouldStop()) {
        return
      }
      if (!older.ok || older.page.window.oldest?.sequence === oldest.sequence) {
        break
      }
      // Bound re-anchoring when head trimming makes older pages discontiguous.
      if (oldestStructuredAgentSessionCursor(getState())?.sequence !== oldest.sequence) {
        anchorSlides += 1
        if (anchorSlides >= OLDER_PAGE_ANCHOR_ATTEMPTS) {
          break
        }
        continue
      }
      apply({ type: 'older-page', requestedCursor: oldest, page: older.page })
      if (shouldStop()) {
        return
      }
      restored = getState().items.filter(countsTowardInitialHistory).length
    }
  }

  let key: string | null = null
  let resolveKey: () => string | null = () => null
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastCursor: string | undefined
  let base: { checksum: string | null; epoch: string | null } = { checksum: null, epoch: null }
  let rejected: { liveEpoch: string; storedEpoch: string | null } | undefined
  let saving = false
  let queued = false
  let disposed = false

  async function persist(): Promise<void> {
    const storageKey = key
    const current = getState()
    const cursor = current.cursor
    const observed = base
    const stillCurrent = () =>
      !disposed &&
      base === observed &&
      resolveKey() === storageKey &&
      getState().cursor?.epoch === cursor?.epoch
    if (!storageKey || !cursor || JSON.stringify(cursor) === lastCursor || !stillCurrent()) {
      return
    }
    let checksum = await saveJournalWindow(storageKey, current, 'windows', observed)
    if (checksum === false && target && stillCurrent()) {
      const winner = await readJournalWindowSnapshot(storageKey, sessionId)
      const storedEpoch = winner.page?.epoch ?? null
      if (
        !stillCurrent() ||
        storedEpoch === cursor.epoch ||
        (rejected?.liveEpoch === cursor.epoch && rejected.storedEpoch === storedEpoch)
      ) {
        return
      }
      // Epochs are opaque; only the host can tell whether our window or the other writer is newer.
      const { page } = await callStructuredAgentSession<AgentSessionHistoryResult>(
        target,
        'agentSession.history',
        { sessionId, direction: 'tail', limit: 1 }
      )
      const head = page.liveCursor ?? page.window.nextCursor
      if (
        !stillCurrent() ||
        page.sessionId !== sessionId ||
        page.direction !== 'tail' ||
        !isAgentJournalCursor(head) ||
        head.epoch !== page.epoch
      ) {
        return
      }
      if (head.epoch !== cursor.epoch) {
        rejected = { liveEpoch: cursor.epoch, storedEpoch }
        return
      }
      if (head.sequence < cursor.sequence) {
        return
      }
      checksum = await saveJournalWindow(storageKey, current, 'windows', {
        checksum: winner.checksum
      })
      if (checksum === false && storedEpoch && stillCurrent()) {
        const latest = await readJournalWindowSnapshot(storageKey, sessionId)
        if (
          !stillCurrent() ||
          latest.page?.epoch !== storedEpoch ||
          latest.checksum === winner.checksum
        ) {
          return
        }
        checksum = await saveJournalWindow(storageKey, current, 'windows', {
          checksum: latest.checksum
        })
      }
    }
    if (checksum && stillCurrent()) {
      base = { checksum, epoch: cursor.epoch }
      lastCursor = JSON.stringify(cursor)
      rejected = undefined
    }
  }
  function scheduleSave(): void {
    if (disposed || timer || saving || !queued) {
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      queued = false
      saving = true
      void persist()
        .catch(() => {})
        .finally(() => {
          saving = false
          scheduleSave()
        })
    }, 1500)
  }

  return {
    forRun(getAppState: () => AppState, initial: boolean) {
      resolveKey = () => (target ? journalCacheKey(getAppState(), target, sessionId) : null)
      const storageKey = resolveKey()
      if (key !== storageKey) {
        clearTimeout(timer)
        timer = undefined
        lastCursor = undefined
        base = { checksum: null, epoch: null }
        queued = false
        rejected = undefined
        key = storageKey
      }
      if (!initial) {
        return undefined
      }
      if (!storageKey || !target) {
        return hydrate
      }
      return async (stopped: () => boolean) => {
        const cached = await readJournalWindowSnapshot(storageKey, sessionId).catch(() => null)
        if (stopped()) {
          return
        }
        if (cached && storageKey === journalCacheKey(getAppState(), target, sessionId)) {
          base = { checksum: cached.checksum, epoch: cached.page?.epoch ?? null }
          if (cached.page) {
            apply({ type: 'history-page', page: cached.page })
            return
          }
        }
        await hydrate(stopped)
      }
    },
    save(state: StructuredAgentSessionState, precedingEpoch: string | null) {
      key ??= resolveKey()
      if (!base.epoch && precedingEpoch && state.epoch !== precedingEpoch) {
        base = { ...base, epoch: precedingEpoch }
      }
      if (!key || !state.cursor || JSON.stringify(state.cursor) === lastCursor) {
        return
      }
      queued = true
      scheduleSave()
    },
    dispose() {
      disposed = true
      clearTimeout(timer)
    }
  }
}
