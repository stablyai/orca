import type {
  AiVaultSessionTitle,
  AiVaultSessionTitlesArgs,
  AiVaultSessionTitlesResult
} from '../../../../../../shared/ai-vault/contracts/ai-vault-session-title'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  createAiVaultTitleRequestTracker,
  type AiVaultTitleRequest
} from './ai-vault-tab-title-requests'
import { settleAiVaultTitleRequestBatches } from './ai-vault-tab-title-batches'
import { isKnownHarnessInjectedUserTurnText } from '../../../../../../shared/agent-session/journal/harness-injected-user-turns'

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
import { createLiveTitleScans, LIVE_TITLE_SCAN_INTERVAL_MS } from './ai-vault-live-title-scans'

function requestIdentity(request: AiVaultTitleRequest): string {
  return `${request.executionHostId}\0${request.agent}\0${request.providerSession.id}`
}

function isClaudeHarnessTitle(title: Pick<AiVaultSessionTitle, 'agent' | 'title'>): boolean {
  return title.agent === 'claude' && isKnownHarnessInjectedUserTurnText(title.title)
}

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
  const lastSettledAttemptAt = new Map<string, number>()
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
    const titleByIdentity = new Map<string, Pick<AiVaultSessionTitle, 'title' | 'kind'>>()
    for (const title of result.titles) {
      // Older hosts still name Claude sessions with harness markup such as /clear's command caveat.
      if (title.title.trim() && !isClaudeHarnessTitle(title)) {
        titleByIdentity.set(`${first.executionHostId}\0${title.agent}\0${title.sessionId}`, {
          title: title.title.trim(),
          kind: title.kind
        })
      }
    }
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

    const state = dependencies.getState()
    const statuses = dependencies.readStatuses()
    const { requests, byKey: currentKeys } = currentRequests(state)
    for (const key of lastSettledAttemptAt.keys()) {
      if (!currentKeys.has(key)) {
        lastSettledAttemptAt.delete(key)
      }
    }
    for (const key of dirty) {
      if (!currentKeys.has(key)) {
        dirty.delete(key)
      }
    }
    liveTitleScans.retain(currentKeys)
    const now = Date.now()
    const storedTitles = storedAiVaultTitles(state, requests)
    const requestsToScan = requests.filter((request) => {
      if (!supportsAiVaultTitleRequest(statuses, request)) {
        return false
      }
      const stored = storedTitles(request)
      const identityMatches =
        stored?.agent === request.agent && stored.sessionId === request.providerSession.id
      const last = lastSettledAttemptAt.get(aiVaultTitleRequestKey(request))
      // Drop a harness-markup title saved from an older host once, and re-ask.
      const savedHarnessTitle =
        identityMatches && last === undefined && isClaudeHarnessTitle(stored)
      if (stored && (!identityMatches || savedHarnessTitle)) {
        writeTitle(request, null)
      }
      return (
        !identityMatches ||
        savedHarnessTitle ||
        !stored?.title.trim() ||
        (request.refresh && last === undefined) ||
        // Titles saved before they carried a kind are asked for once, so a sleeping session's name can outrank its quick-command label.
        (!stored?.kind && last === undefined) ||
        (request.refresh &&
          (dirty.has(aiVaultTitleRequestKey(request)) ||
            (liveTitleScans.has(aiVaultTitleRequestKey(request)) &&
              now - last! >= LIVE_TITLE_SCAN_INTERVAL_MS) ||
            now - last! >=
              titleRefreshInterval(statuses, request, stored) /
                (supportsSessionTitleRefresh(statuses, request) ? 2 : 1)))
      )
    })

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
      const currentStoredTitles = storedAiVaultTitles(currentState, currentRequestList)
      const delays = currentRequestList
        .filter(
          (request) => request.refresh && supportsAiVaultTitleRequest(currentStatuses, request)
        )
        .map((request) =>
          Math.max(
            0,
            (lastSettledAttemptAt.get(aiVaultTitleRequestKey(request)) ?? Date.now()) +
              (liveTitleScans.has(aiVaultTitleRequestKey(request))
                ? LIVE_TITLE_SCAN_INTERVAL_MS
                : titleRefreshInterval(currentStatuses, request, currentStoredTitles(request))) -
              Date.now()
          )
        )
      if (delays.length > 0) {
        refreshTimer = setTimer(schedule, Math.min(...delays))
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

  const unsubscribe = dependencies.subscribe((state, previous, statuses, previousStatuses) => {
    if (writing) {
      requestsTracker.sync(state)
      return
    }
    const synced = requestsTracker.sync(state)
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
      dirty.size > 0 ||
      synced.changed ||
      storedAiVaultTitlesChanged(state, previous, requestsTracker.byTabId)
    ) {
      schedule()
      return
    }
    // Why: host-status pings are frequent and usually leave capabilities alone; only schedule when
    // some host's title-refresh support flipped for an indexed conversation.
    const changedHosts = changedTitleRefreshHosts(statuses, previousStatuses)
    if (changedHosts.size > 0 && requestsTracker.hasAnyForHosts(changedHosts)) {
      schedule()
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
  schedule()

  return () => {
    stopped = true
    requestsTracker.clear()
    unsubscribe()
    unsubscribeLiveTitles()
    cancelScheduled?.()
    cancelScheduled = null
    if (refreshTimer !== null) {
      clearTimer(refreshTimer)
    }
  }
}
