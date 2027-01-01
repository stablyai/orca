import type {
  AiVaultSessionTitle,
  AiVaultSessionTitlesArgs,
  AiVaultSessionTitlesResult
} from '#shared/ai-vault/contracts/ai-vault-session-title'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  createAiVaultTitleRequestTracker,
  type AiVaultTitleRequest
} from './ai-vault-tab-title-requests'
import { settleAiVaultTitleRequestBatches } from './ai-vault-tab-title-batches'
import {
  isClaudeHarnessTitle,
  requestIdentity,
  usableTitlesByIdentity
} from './ai-vault-tab-title-results'

import {
  aiVaultTitleRequestKey,
  changedOwningPaneTitleRequests,
  changedTitleRefreshHosts,
  storedAiVaultTitles,
  storedAiVaultTitlesChanged,
  supportsAiVaultTitleRequest,
  titleRefreshInterval,
  supportsSessionTitleRefresh
} from './ai-vault-tab-title-freshness'
import {
  createLiveTitleScans,
  LIVE_TITLE_SCAN_INTERVAL_MS,
  nextTitlePass
} from './ai-vault-live-title-scans'

type SyncDependencies = {
  getState: () => AppState
  resolveSessionTitles: (args: AiVaultSessionTitlesArgs) => Promise<AiVaultSessionTitlesResult>
  subscribe: (
    listener: (
      state: AppState,
      previous: AppState,
      statuses: RuntimeStatuses,
      previousStatuses: RuntimeStatuses
    ) => void
  ) => () => void
  /** Tabs whose title changed without a store write. */
  subscribeLiveTitles: (listener: (tabIds: ReadonlySet<string>) => void) => () => void
  readStatuses: () => RuntimeStatuses
  scheduleReconcile?: (callback: () => void) => () => void
  setTimer?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout> | number
  clearTimer?: (timer: ReturnType<typeof setTimeout> | number) => void
}

function scheduleMicrotask(callback: () => void): () => void {
  let cancelled = false
  queueMicrotask(() => {
    if (!cancelled) {
      callback()
    }
  })
  return () => {
    cancelled = true
  }
}

function isRequestWorking(state: AppState, request: AiVaultTitleRequest): boolean {
  return state.agentStatusByPaneKey.get(request.paneKey)?.state === 'working'
}

function markWorkingTransitions(
  state: AppState,
  statuses: RuntimeStatuses,
  requests: Iterable<AiVaultTitleRequest>,
  lastWorkingByKey: Map<string, boolean>,
  dirty: Set<string>
): boolean {
  let marked = false
  for (const request of requests) {
    const key = aiVaultTitleRequestKey(request)
    if (!request.refresh) {
      lastWorkingByKey.delete(key)
      continue
    }
    if (!supportsAiVaultTitleRequest(statuses, request)) {
      continue
    }
    const working = isRequestWorking(state, request)
    const previousWorking = lastWorkingByKey.get(key)
    lastWorkingByKey.set(key, working)
    if (previousWorking !== undefined && previousWorking !== working) {
      dirty.add(key)
      marked = true
    }
  }
  return marked
}

function hasSupportedDirtyRequest(
  dirty: ReadonlySet<string>,
  requests: Iterable<AiVaultTitleRequest>,
  statuses: RuntimeStatuses
): boolean {
  if (dirty.size === 0) {
    return false
  }
  for (const request of requests) {
    if (
      dirty.has(aiVaultTitleRequestKey(request)) &&
      supportsAiVaultTitleRequest(statuses, request)
    ) {
      return true
    }
  }
  return false
}

function nextScheduledTitlePass(
  state: AppState,
  statuses: RuntimeStatuses,
  requests: AiVaultTitleRequest[],
  lastSettledAttemptAt: ReadonlyMap<string, number>,
  liveTitleScans: { has: (key: string) => boolean }
): { full: boolean; delay: number } | null {
  const storedTitles = storedAiVaultTitles(state, requests)
  return nextTitlePass(
    requests.filter(
      (request) =>
        request.refresh &&
        supportsAiVaultTitleRequest(statuses, request) &&
        (isRequestWorking(state, request) || liveTitleScans.has(aiVaultTitleRequestKey(request)))
    ),
    lastSettledAttemptAt,
    liveTitleScans,
    (request) =>
      isRequestWorking(state, request)
        ? titleRefreshInterval(statuses, request, storedTitles(request))
        : Infinity
  )
}

function shouldScanTitleRequest(args: {
  request: AiVaultTitleRequest
  key: string
  state: AppState
  statuses: RuntimeStatuses
  fullPass: boolean
  now: number
  lastSettledAttemptAt: ReadonlyMap<string, number>
  lastWorkingByKey: Map<string, boolean>
  dirty: ReadonlySet<string>
  liveTitleScans: { has: (key: string) => boolean }
  storedTitles: ReturnType<typeof storedAiVaultTitles>
  writeTitle: (
    request: AiVaultTitleRequest,
    title: Pick<AiVaultSessionTitle, 'title' | 'kind'> | null
  ) => void
}): boolean {
  const {
    request,
    key,
    state,
    statuses,
    fullPass,
    now,
    lastSettledAttemptAt,
    lastWorkingByKey,
    dirty,
    liveTitleScans,
    storedTitles,
    writeTitle
  } = args
  const supported = supportsAiVaultTitleRequest(statuses, request)
  const working = isRequestWorking(state, request)
  if (!request.refresh) {
    lastWorkingByKey.delete(key)
  } else if (supported) {
    lastWorkingByKey.set(key, working)
  }
  if (!supported) {
    return false
  }
  const last = lastSettledAttemptAt.get(key)
  const retitleDue =
    liveTitleScans.has(key) && (last === undefined || now - last >= LIVE_TITLE_SCAN_INTERVAL_MS)
  if (!fullPass) {
    return retitleDue
  }
  const stored = storedTitles(request)
  const identityMatches =
    stored?.agent === request.agent && stored.sessionId === request.providerSession.id
  // Drop a harness-markup title saved from an older host once, and re-ask.
  const savedHarnessTitle = identityMatches && last === undefined && isClaudeHarnessTitle(stored)
  if (stored && (!identityMatches || savedHarnessTitle)) {
    writeTitle(request, null)
  }
  if (liveTitleScans.has(key) && !retitleDue && !dirty.has(key)) {
    // Its own paced scan is already coming.
    return false
  }
  return (
    !identityMatches ||
    savedHarnessTitle ||
    !stored?.title.trim() ||
    (request.refresh && last === undefined) ||
    // Titles saved before they carried a kind are asked for once, so a sleeping session's name can outrank its quick-command label.
    (!stored?.kind && last === undefined) ||
    (request.refresh &&
      (dirty.has(key) ||
        retitleDue ||
        (working &&
          now - last! >=
            titleRefreshInterval(statuses, request, stored) /
              (supportsSessionTitleRefresh(statuses, request) ? 2 : 1))))
  )
}

export function startAiVaultTabTitleSync(dependencies: SyncDependencies): () => void {
  const setTimer = dependencies.setTimer ?? setTimeout
  const clearTimer =
    dependencies.clearTimer ??
    ((timer: ReturnType<typeof setTimeout> | number) =>
      clearTimeout(timer as ReturnType<typeof setTimeout>))
  let refreshTimer: ReturnType<typeof setTimeout> | number | null = null
  let scanInFlight = false
  let scanAgain = false
  let scheduled = false
  let cancelScheduled: (() => void) | null = null
  let stopped = false
  let writing = false
  // Live titles can change every second, so on their own they only scan the retitled sessions.
  let fullPassPending = false
  const lastSettledAttemptAt = new Map<string, number>()
  const lastWorkingByKey = new Map<string, boolean>()
  const dirty = new Set<string>()
  const liveTitleScans = createLiveTitleScans()
  const requestsTracker = createAiVaultTitleRequestTracker()

  const currentRequests = (state = dependencies.getState()) => requestsTracker.snapshot(state)

  const writeTitle = (
    request: AiVaultTitleRequest,
    title: Pick<AiVaultSessionTitle, 'title' | 'kind'> | null
  ): void => {
    writing = true
    try {
      dependencies.getState().setAiVaultTabTitle(
        request.tabId,
        title
          ? {
              agent: request.agent,
              sessionId: request.providerSession.id,
              title: title.title,
              ...(title.kind ? { kind: title.kind } : {})
            }
          : null
      )
    } finally {
      writing = false
    }
  }

  const resolveBatch = async (requests: AiVaultTitleRequest[]): Promise<void> => {
    const first = requests[0]!
    const result = await dependencies.resolveSessionTitles({
      executionHostScope: first.executionHostId,
      requests: requests.map((request) => ({
        agent: request.agent,
        sessionId: request.providerSession.id,
        ...(request.providerSession.transcriptPath
          ? { transcriptPath: request.providerSession.transcriptPath }
          : {})
      }))
    })
    if (stopped) {
      return
    }
    const titleByIdentity = usableTitlesByIdentity(first.executionHostId, result.titles)
    const currentByTabId = currentRequests().byTabId
    for (const request of requests) {
      const current = currentByTabId.get(request.tabId)
      const title = titleByIdentity.get(requestIdentity(request))
      if (current && aiVaultTitleRequestKey(current) === aiVaultTitleRequestKey(request) && title) {
        writeTitle(request, title)
      }
    }
  }

  const reconcile = async (): Promise<void> => {
    scheduled = false
    if (stopped) {
      return
    }
    if (scanInFlight) {
      scanAgain = true
      return
    }
    if (refreshTimer !== null) {
      clearTimer(refreshTimer)
      refreshTimer = null
    }
    const fullPass = fullPassPending
    fullPassPending = false

    const state = dependencies.getState()
    const statuses = dependencies.readStatuses()
    const { requests, byKey: currentKeys } = currentRequests(state)
    for (const kept of [lastSettledAttemptAt, dirty, lastWorkingByKey]) {
      for (const key of kept.keys()) {
        if (!currentKeys.has(key)) {
          kept.delete(key)
        }
      }
    }
    liveTitleScans.retain(currentKeys)
    const now = Date.now()
    const storedTitles = storedAiVaultTitles(state, requests)
    const requestsToScan = requests.filter((request) =>
      shouldScanTitleRequest({
        request,
        key: aiVaultTitleRequestKey(request),
        state,
        statuses,
        fullPass,
        now,
        lastSettledAttemptAt,
        lastWorkingByKey,
        dirty,
        liveTitleScans,
        storedTitles,
        writeTitle
      })
    )

    if (requestsToScan.length > 0) {
      scanInFlight = true
      for (const request of requestsToScan) {
        const key = aiVaultTitleRequestKey(request)
        dirty.delete(key)
        liveTitleScans.markScanned(key, request, state)
      }
      await settleAiVaultTitleRequestBatches(
        requestsToScan,
        async (batch) => {
          try {
            await resolveBatch(batch)
          } finally {
            // Failed attempts pace live refreshes without settling a missing name.
            for (const request of batch) {
              lastSettledAttemptAt.set(aiVaultTitleRequestKey(request), Date.now())
            }
          }
        },
        () => (stopped ? new Map() : currentRequests().byKey)
      )
      scanInFlight = false
    }

    if (scanAgain) {
      scanAgain = false
      schedule()
    } else if (!stopped) {
      const currentState = dependencies.getState()
      const currentStatuses = dependencies.readStatuses()
      const { requests: currentRequestList } = currentRequests(currentState)
      const next = nextScheduledTitlePass(
        currentState,
        currentStatuses,
        currentRequestList,
        lastSettledAttemptAt,
        liveTitleScans
      )
      if (next) {
        refreshTimer = setTimer(next.full ? scheduleFullPass : schedule, next.delay)
      }
    }
  }

  function schedule(): void {
    if (scheduled || stopped) {
      return
    }
    scheduled = true
    cancelScheduled = (dependencies.scheduleReconcile ?? scheduleMicrotask)(() => {
      cancelScheduled = null
      void reconcile()
    })
  }

  function scheduleFullPass(): void {
    fullPassPending = true
    schedule()
  }

  const unsubscribe = dependencies.subscribe((state, previous, statuses, previousStatuses) => {
    const synced = requestsTracker.sync(state)
    if (writing) {
      if (
        (synced.changed || state.agentStatusByPaneKey !== previous.agentStatusByPaneKey) &&
        markWorkingTransitions(
          state,
          statuses,
          requestsTracker.byTabId.values(),
          lastWorkingByKey,
          dirty
        )
      ) {
        scheduleFullPass()
      }
      return
    }
    // Why: host-status pings are frequent and usually leave capabilities alone; only walk for
    // hosts whose title-refresh or agent support flipped for an indexed conversation.
    const changedHosts = changedTitleRefreshHosts(statuses, previousStatuses)
    const hostSupportChanged = changedHosts.size > 0 && requestsTracker.hasAnyForHosts(changedHosts)
    if (
      synced.changed ||
      state.agentStatusByPaneKey !== previous.agentStatusByPaneKey ||
      hostSupportChanged
    ) {
      markWorkingTransitions(
        state,
        statuses,
        requestsTracker.byTabId.values(),
        lastWorkingByKey,
        dirty
      )
    }
    if (state.runtimePaneTitlesByTabId !== previous.runtimePaneTitlesByTabId) {
      for (const key of changedOwningPaneTitleRequests(
        state,
        previous,
        statuses,
        requestsTracker.byTabId
      )) {
        dirty.add(key)
      }
    }
    if (
      hasSupportedDirtyRequest(dirty, requestsTracker.byTabId.values(), statuses) ||
      synced.changed ||
      hostSupportChanged ||
      storedAiVaultTitlesChanged(state, previous, requestsTracker.byTabId)
    ) {
      scheduleFullPass()
    }
  })
  const unsubscribeLiveTitles = dependencies.subscribeLiveTitles((tabIds) => {
    if (
      liveTitleScans.noteRetitledTabs(
        tabIds,
        dependencies.getState(),
        dependencies.readStatuses(),
        requestsTracker.byTabId
      )
    ) {
      schedule()
    }
  })
  scheduleFullPass()

  return () => {
    stopped = true
    requestsTracker.clear()
    lastWorkingByKey.clear()
    unsubscribe()
    unsubscribeLiveTitles()
    cancelScheduled?.()
    cancelScheduled = null
    if (refreshTimer !== null) {
      clearTimer(refreshTimer)
    }
  }
}
