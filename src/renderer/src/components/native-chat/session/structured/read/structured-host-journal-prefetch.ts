import { useAppStore } from '@/store'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { toRuntimeExecutionHostId } from '../../../../../../../shared/execution-host/execution-host'
import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  type AgentSessionHistoryResult
} from '../../../../../../../shared/agent-session/agent-session-wire'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession
} from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  journalCacheKey,
  readJournalWindowSnapshot,
  saveJournalWindow
} from './structured-session-journal-cache'

/** Each unmounted journal takes one bounded page per queue turn. Tabs have their own live subscriber. */
function watchHost(
  target: RuntimeClientTarget,
  tabbed: (sessionId: string, workspaceId: string) => boolean
) {
  const feed = getStructuredAgentSessionStatusFeed(target)
  const pending = new Set<string>()
  let stopped = false
  let reading = false
  let delay = 250
  let timer: ReturnType<typeof setTimeout> | undefined
  async function catchUp(sessionId: string): Promise<void> {
    const project = feed.getSnapshot().get(sessionId)?.workspaceId
    if (
      !project ||
      tabbed(sessionId, project) ||
      feed.getSessionObservation(sessionId) !== 'live'
    ) {
      return
    }
    const key = journalCacheKey(useAppStore.getState(), target, sessionId, project)
    if (!key) {
      return
    }
    const valid = () =>
      !stopped &&
      feed.getSnapshot().get(sessionId)?.workspaceId === project &&
      !tabbed(sessionId, project) &&
      key === journalCacheKey(useAppStore.getState(), target, sessionId, project)
    const { page: base, checksum } = await readJournalWindowSnapshot(key, sessionId).catch(() => ({
      page: null,
      checksum: null
    }))
    if (!valid()) {
      return
    }
    const cursor = base?.window.nextCursor
    const read = (after: typeof cursor) =>
      callStructuredAgentSession<AgentSessionHistoryResult>(target, 'agentSession.history', {
        sessionId,
        limit: AGENT_SESSION_HISTORY_MAX_LIMIT,
        ...(after ? { direction: 'after', cursor: after } : { direction: 'tail' })
      })
    let result = await read(cursor)
    if (!valid()) {
      return
    }
    const next = result.page.window.nextCursor
    if (
      result.ok &&
      cursor &&
      (result.page.direction !== 'after' ||
        next.epoch !== cursor.epoch ||
        next.sequence < cursor.sequence ||
        (result.page.hasNewer && next.sequence === cursor.sequence))
    ) {
      result = await read(undefined)
      if (!valid()) {
        return
      }
    }
    const page = result.page
    if (page.sessionId !== sessionId) {
      throw new Error('Journal page belongs to another session')
    }
    let state = EMPTY_STRUCTURED_AGENT_SESSION
    if (base && cursor && result.ok && page.direction === 'after') {
      if (page.window.nextCursor.sequence === cursor.sequence) {
        return
      }
      state = reduceStructuredAgentSession(state, { type: 'history-page', page: base })
      state = reduceStructuredAgentSession(state, {
        type: 'event',
        event: {
          type: 'batch',
          sessionId,
          batch: {
            cursor: page.window.nextCursor,
            items: page.items,
            submissions: page.submissions,
            removedItemIds: page.removedItemIds
          }
        }
      })
    } else {
      state = reduceStructuredAgentSession(state, { type: 'history-page', page })
    }
    const saved = await saveJournalWindow(key, state, 'prefetched', { checksum })
    if (valid() && (saved === false || (saved && page.hasNewer))) {
      pending.add(sessionId)
    }
  }
  function schedule() {
    if (stopped || reading || timer !== undefined || !pending.size) {
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      const id = pending.values().next().value
      if (id === undefined) {
        return
      }
      pending.delete(id)
      reading = true
      void catchUp(id)
        .then(() => {
          delay = 250
        })
        .catch(() => {
          if (!stopped && feed.getSessionObservation(id) === 'live') {
            pending.add(id)
          }
          delay = Math.min(delay * 2, 30_000)
        })
        .finally(() => {
          reading = false
          schedule()
        })
    }, delay)
  }
  const changed = (ids: ReadonlySet<string> | null) => {
    for (const id of ids ?? feed.getSnapshot().keys()) {
      const row = feed.getSnapshot().get(id)
      if (row && !tabbed(id, row.workspaceId) && feed.getSessionObservation(id) === 'live') {
        pending.add(id)
      } else {
        pending.delete(id)
      }
    }
    schedule()
  }
  const unsubscribe = feed.subscribe(changed)
  const release = feed.activate()
  changed(null)
  return () => {
    stopped = true
    clearTimeout(timer)
    pending.clear()
    unsubscribe()
    release()
  }
}

export function startHostJournalPrefetch(
  hasTab: (host: string, project: string, sessionId: string) => boolean
) {
  if (typeof indexedDB === 'undefined' || isWebClientLocation()) {
    return () => {}
  }
  const hosts = new Map<string, () => void>()
  function reconcile() {
    const state = useAppStore.getState()
    const targets: RuntimeClientTarget[] = [
      { kind: 'local' },
      ...state.runtimeEnvironments.map((env) => ({
        kind: 'environment' as const,
        environmentId: env.id
      }))
    ]
    const present = new Set<string>()
    for (const target of targets) {
      const host =
        target.kind === 'local' ? 'local' : toRuntimeExecutionHostId(target.environmentId)
      const pair =
        target.kind === 'local'
          ? null
          : state.runtimeEnvironments.find((env) => env.id === target.environmentId)
      const key = JSON.stringify([
        state.activeOrcaProfileId,
        host,
        pair?.pairingRevision ?? pair?.createdAt
      ])
      present.add(key)
      if (!hosts.has(key) && state.activeOrcaProfileId) {
        hosts.set(
          key,
          watchHost(target, (sessionId, project) => hasTab(host, project, sessionId))
        )
      }
    }
    for (const [key, release] of hosts) {
      if (!present.has(key)) {
        hosts.delete(key)
        release()
      }
    }
  }
  const unsubscribe = useAppStore.subscribe((next, previous) => {
    if (
      next.runtimeEnvironments !== previous.runtimeEnvironments ||
      next.activeOrcaProfileId !== previous.activeOrcaProfileId
    ) {
      reconcile()
    }
  })
  reconcile()
  return () => {
    unsubscribe()
    hosts.forEach((release) => release())
    hosts.clear()
  }
}
