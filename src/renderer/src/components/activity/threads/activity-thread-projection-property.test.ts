import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { advanceTranslationResourceVersion } from '@/i18n/translation-resource-version'
import { useAppStore } from '@/store'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '@/store/record-transitions/keyed-record-transitions'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { MigrationUnsupportedPtyEntry } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AgentStatusEntry,
  AgentStatusState
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { toAppSshPtyId } from '../../../../../shared/remote-runtime/ssh/ssh-pty-id'
import type { Worktree } from '../../../../../shared/worktree/types'
import { createActivityEventBuildCache } from '../events/activity-event-build-cache'
import { buildActivityEvents } from '../events/activity-event-builder'
import { hasFreshActivityLiveAgent } from '../events/activity-event-state'
import { updatePane } from './activity-thread-fleet.test-fixture'
import { buildAgentPaneThreads } from './activity-thread-builder'
import {
  getActivityThreadInputs,
  readActivityThreadSnapshot,
  readActivityInboxThreadSnapshot,
  subscribeActivityThreads,
  type ActivityThreadInputs,
  type ActivityThreadMode,
  type ActivityThreadSnapshot
} from './activity-thread-projection'
import { activityEventsArgsFromStoreData } from './use-agent-pane-thread-store-data'
import {
  BASE_NOW,
  makeStatusEntry,
  makeTerminalTab,
  makeWorktree,
  paneKeyForTab,
  REMOTE_ENV_ID,
  REMOTE_HOST_ID,
  seedPropertyStore,
  SSH_CONN_ID,
  type PropertyFixtureIds
} from './activity-thread-projection.test-fixture'

const STATES: readonly AgentStatusState[] = ['working', 'waiting', 'blocked', 'done']
const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸']

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Full uncached recompute of `ActivityThreadSnapshot` directly from `inputs` at `now`. */
function fullRecomputeSnapshot(
  mode: ActivityThreadMode,
  inputs: ActivityThreadInputs,
  now: number
): ActivityThreadSnapshot {
  const { storeData } = inputs
  if (
    mode === 'live' &&
    !hasFreshActivityLiveAgent(
      storeData.agentStatusByPaneKey,
      storeData.migrationUnsupportedByPtyId
    )
  ) {
    return { storeData, allThreads: [] }
  }
  const built = buildActivityEvents(
    activityEventsArgsFromStoreData(storeData, inputs.chatNames, now)
  )
  const allThreads = buildAgentPaneThreads({
    events:
      mode === 'live'
        ? built.events.filter((event) => built.liveAgentByPaneKey[event.entry.paneKey])
        : built.events,
    liveAgentByPaneKey: built.liveAgentByPaneKey,
    paneEntryByPaneKey: built.paneEntryByPaneKey,
    generatedTitlesEnabled: storeData.generatedTitlesEnabled
  })
  return { storeData, allThreads }
}

function applyRandomPropertyStep(params: {
  step: number
  rand: () => number
  ids: PropertyFixtureIds
  nextDynamicId: { value: number }
  advanceTime: (ms: number) => void
  allowUnsupported: boolean
}): string {
  const { step, rand, ids, nextDynamicId, advanceTime, allowUnsupported } = params
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]
  const now = Date.now()
  const roll = rand()

  // Weight high-frequency incremental ops (~65%) so the incremental path is hammered across every seed.
  if (roll < 0.22) {
    useAppStore.setState((s) => {
      const presentWts = Object.keys(s.tabsByWorktree).filter(
        (id) => (s.tabsByWorktree[id]?.length ?? 0) > 0
      )
      if (presentWts.length === 0) {
        return s
      }
      const wtId = pick(presentWts)
      const bucket = s.tabsByWorktree[wtId]
      const tabIndex = Math.floor(rand() * bucket.length)
      const tab = bucket[tabIndex]
      const title = `${pick(SPINNER_FRAMES)} step-${step}`
      const nextBucket = bucket.map((item, idx) => (idx === tabIndex ? { ...item, title } : item))
      const nextTabs = replaceTabBuckets(s.tabsByWorktree, [[wtId, nextBucket]])
      const unifiedBucket = s.unifiedTabsByWorktree[wtId]
      const nextUnified = unifiedBucket
        ? replaceTabBuckets(s.unifiedTabsByWorktree, [
            [
              wtId,
              unifiedBucket.map((u) =>
                u.contentType === 'terminal' && u.entityId === tab.id ? { ...u, label: title } : u
              )
            ]
          ])
        : s.unifiedTabsByWorktree
      return { tabsByWorktree: nextTabs, unifiedTabsByWorktree: nextUnified }
    })
    return 'title-only'
  }

  if (roll < 0.42) {
    // Status transition (including live -> done -> live and equal-timestamp ties)
    useAppStore.setState((s) => {
      const keys = Array.from(s.agentStatusByPaneKey.keys())
      if (keys.length === 0) {
        return s
      }
      const paneKey = pick(keys)
      const existing = s.agentStatusByPaneKey.get(paneKey)!
      const nextState = pick(STATES)
      const tieTimestamp = rand() < 0.35 ? BASE_NOW - 2_000 : now - 500
      const nextEntry: AgentStatusEntry = {
        ...existing,
        state: nextState,
        prompt: `prompt-${step}`,
        updatedAt: now,
        stateStartedAt: tieTimestamp,
        stateObservedAt: tieTimestamp,
        stateHistory:
          existing.state === 'done'
            ? [
                ...existing.stateHistory.slice(-2),
                {
                  state: 'done',
                  prompt: existing.prompt,
                  startedAt: existing.stateStartedAt,
                  observedAt: existing.stateObservedAt ?? existing.stateStartedAt
                }
              ]
            : existing.stateHistory
      }
      return { agentStatusByPaneKey: s.agentStatusByPaneKey.replace([[paneKey, nextEntry]]) }
    })
    return 'status-update'
  }

  if (roll < 0.5) {
    useAppStore.setState((s) => {
      const keys = Array.from(s.agentStatusByPaneKey.keys())
      if (keys.length === 0) {
        return s
      }
      const paneKey = pick(keys)
      return rand() < 0.5
        ? {
            acknowledgedAgentsByPaneKey: replaceRecordEntries(s.acknowledgedAgentsByPaneKey, [
              [paneKey, now]
            ])
          }
        : {
            activityClearedAtByPaneKey: replaceRecordEntries(s.activityClearedAtByPaneKey, [
              [paneKey, now - 10_000]
            ])
          }
    })
    return 'ack-or-clear'
  }

  if (roll < 0.56) {
    useAppStore.setState((s) => {
      const tabId = pick(['tab-0', 'tab-1', 'tab-2', 'tab-folder', 'tab-pty-host'])
      const alive = (s.ptyIdsByTabId[tabId]?.length ?? 0) > 0
      return {
        ptyIdsByTabId: replaceRecordEntries(s.ptyIdsByTabId, [
          [tabId, alive ? null : [`pty-${tabId}`]]
        ])
      }
    })
    return 'pty-liveness'
  }

  if (roll < 0.61) {
    // Workspace sleep (paneSleep) toggle
    useAppStore.setState((s) => {
      const keys = Array.from(s.agentStatusByPaneKey.keys())
      if (keys.length === 0) {
        return s
      }
      const paneKey = pick(keys)
      const existing = s.agentStatusByPaneKey.get(paneKey)!
      const nextEntry: AgentStatusEntry = existing.paneSleep
        ? { ...existing, paneSleep: undefined, updatedAt: now }
        : { ...existing, paneSleep: { ptyId: `pty-sleep-${step}` }, updatedAt: now }
      return { agentStatusByPaneKey: s.agentStatusByPaneKey.replace([[paneKey, nextEntry]]) }
    })
    return 'pane-sleep'
  }

  if (roll < 0.66) {
    // Decorative runtime pane title write (should not wake subscribers)
    useAppStore.setState((s) => ({
      runtimePaneTitlesByTabId: replaceRecordEntries<Record<number, string>>(
        s.runtimePaneTitlesByTabId,
        [['tab-0', { ...s.runtimePaneTitlesByTabId['tab-0'], 1: `⠙ frame-${step}` }]]
      )
    }))
    return 'decorative-title'
  }

  if (roll < 0.7) {
    // SSH / runtime PTY-derived host change on tab-pty-host (no unified executionHostId)
    useAppStore.setState((s) => {
      const wtId = ids.wtIds[2]
      const bucket = s.tabsByWorktree[wtId]
      if (!bucket) {
        return s
      }
      const nextPtyId = pick([
        'pty-local-host',
        toAppSshPtyId(SSH_CONN_ID, `relay-${step}`),
        toRemoteRuntimePtyId(`remote-${step}`, REMOTE_ENV_ID)
      ])
      const nextBucket = bucket.map((tab) =>
        tab.id === ids.ptyHostTabId ? { ...tab, ptyId: nextPtyId } : tab
      )
      return { tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [[wtId, nextBucket]]) }
    })
    return 'pty-host-change'
  }

  if (roll < 0.74) {
    // Tab move between workspaces (wtIds[0] <-> wtIds[1])
    useAppStore.setState((s) => {
      const [wtA, wtB] = ids.wtIds
      const inA = (s.tabsByWorktree[wtA] ?? []).some((t) => t.id === ids.movableTabId)
      const fromWt = inA ? wtA : wtB
      const toWt = inA ? wtB : wtA
      const fromTabs = s.tabsByWorktree[fromWt] ?? []
      const movingTab = fromTabs.find((t) => t.id === ids.movableTabId)
      if (!movingTab) {
        return s
      }
      const nextFromTabs = fromTabs.filter((t) => t.id !== ids.movableTabId)
      const nextToTabs = [...(s.tabsByWorktree[toWt] ?? []), { ...movingTab, worktreeId: toWt }]
      const fromUnified = s.unifiedTabsByWorktree[fromWt] ?? []
      const movingUnified = fromUnified.find(
        (u) => u.contentType === 'terminal' && u.entityId === ids.movableTabId
      )
      const nextUnified = movingUnified
        ? replaceTabBuckets(s.unifiedTabsByWorktree, [
            [fromWt, fromUnified.filter((u) => u !== movingUnified)],
            [
              toWt,
              [...(s.unifiedTabsByWorktree[toWt] ?? []), { ...movingUnified, worktreeId: toWt }]
            ]
          ])
        : s.unifiedTabsByWorktree
      return {
        tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [
          [fromWt, nextFromTabs],
          [toWt, nextToTabs]
        ]),
        unifiedTabsByWorktree: nextUnified
      }
    })
    return 'tab-move'
  }

  if (roll < 0.78) {
    // Structured chat tab rename (label / customLabel / generatedLabel)
    useAppStore.setState((s) => {
      const wtId = ids.wtIds[0]
      const unified = s.unifiedTabsByWorktree[wtId]
      if (!unified) {
        return s
      }
      const nextUnified = unified.map((u) =>
        u.id === ids.chatTabId
          ? {
              ...u,
              label: `Chat label ${step}`,
              customLabel: rand() < 0.5 ? `Custom Chat ${step}` : null,
              generatedLabel: `Gen Chat ${step}`
            }
          : u
      )
      return {
        unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [[wtId, nextUnified]])
      }
    })
    return 'chat-tab-rename'
  }

  if (roll < 0.82) {
    // Host change on twin workspace unified tab (in-place addressed bucket write)
    useAppStore.setState((s) => {
      const twinWt = ids.wtIds[2]
      const unified = s.unifiedTabsByWorktree[twinWt]
      if (!unified?.length) {
        return s
      }
      const nextHost =
        unified[0].executionHostId === LOCAL_EXECUTION_HOST_ID
          ? REMOTE_HOST_ID
          : LOCAL_EXECUTION_HOST_ID
      return {
        unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [
          [twinWt, [{ ...unified[0], executionHostId: nextHost }, ...unified.slice(1)]]
        ])
      }
    })
    return 'host-change'
  }

  if (roll < 0.85) {
    useAppStore.setState((s) => {
      const targetIdx = Math.floor(rand() * s.repos.length)
      return {
        repos: s.repos.map((repo, index) =>
          index === targetIdx ? { ...repo, displayName: `${repo.id}-v${step}` } : repo
        )
      }
    })
    return 'repo-rename'
  }

  if (roll < 0.88) {
    useAppStore.setState((s) => ({
      folderWorkspaces: s.folderWorkspaces.map((folder) =>
        folder.id === ids.folderId ? { ...folder, name: `Folder v${step}` } : folder
      )
    }))
    return 'folder-rename'
  }

  if (roll < 0.91) {
    // Translation resource version change (exercises standaloneActivityWorktreeScope invalidation)
    advanceTranslationResourceVersion()
    return 'language-change'
  }

  if (roll < 0.94) {
    const removable = Object.keys(useAppStore.getState().tabsByWorktree).filter((id) =>
      id.includes('/wt/dyn-')
    )
    if (removable.length === 0 || rand() < 0.5) {
      const id = nextDynamicId.value++
      const wtId = `repo-local::/wt/dyn-${id}`
      const tabId = `tab-dyn-${id}`
      const paneKey = paneKeyForTab(tabId, id)
      const hostId = rand() < 0.5 ? LOCAL_EXECUTION_HOST_ID : REMOTE_HOST_ID
      const repoId = hostId === LOCAL_EXECUTION_HOST_ID ? 'repo-local' : 'repo-remote'
      useAppStore.setState((s) => ({
        worktreesByRepo: {
          ...s.worktreesByRepo,
          [repoId]: [
            ...(s.worktreesByRepo[repoId] ?? []),
            makeWorktree(wtId, repoId, `dyn-${id}`, { hostId })
          ]
        },
        tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [
          [wtId, [makeTerminalTab(tabId, wtId, `dyn title ${id}`)]]
        ]),
        unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [
          [
            wtId,
            [
              makeUnifiedTab({
                id: `ut-${tabId}`,
                entityId: tabId,
                worktreeId: wtId,
                groupId: `g-${id}`,
                executionHostId: hostId,
                label: `dyn title ${id}`
              })
            ]
          ]
        ]),
        ptyIdsByTabId: replaceRecordEntries(s.ptyIdsByTabId, [[tabId, [`pty-${tabId}`]]]),
        agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
          [
            paneKey,
            makeStatusEntry(paneKey, {
              tabId,
              worktreeId: wtId,
              state: pick(STATES),
              updatedAt: now,
              stateStartedAt: now - 100
            })
          ]
        ])
      }))
      return 'add-worktree'
    }
    useAppStore.setState((s) => {
      const wtId = pick(removable)
      const tabIds = new Set((s.tabsByWorktree[wtId] ?? []).map((t) => t.id))
      const nextWorktreesByRepo: Record<string, Worktree[]> = {}
      for (const [repoId, list] of Object.entries(s.worktreesByRepo)) {
        nextWorktreesByRepo[repoId] = list.filter((wt) => wt.id !== wtId)
      }
      const dropStatuses: [string, null][] = []
      for (const [paneKey, entry] of s.agentStatusByPaneKey.entries()) {
        if (entry.worktreeId === wtId || (entry.tabId && tabIds.has(entry.tabId))) {
          dropStatuses.push([paneKey, null])
        }
      }
      return {
        worktreesByRepo: nextWorktreesByRepo,
        tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [[wtId, null]]),
        unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [[wtId, null]]),
        agentStatusByPaneKey:
          dropStatuses.length > 0
            ? s.agentStatusByPaneKey.replace(dropStatuses)
            : s.agentStatusByPaneKey
      }
    })
    return 'remove-worktree'
  }

  if (roll < 0.97) {
    if (rand() < 0.6) {
      advanceTime(rand() < 0.5 ? 5_000 : AGENT_STATUS_STALE_AFTER_MS + 1_000)
      useAppStore.setState((s) => ({ agentStatusEpoch: s.agentStatusEpoch + 1 }))
      return 'clock-advance'
    }
    useAppStore.setState((s) => {
      const has = Boolean(s.runtimeAgentOrchestrationByPaneKey[ids.paneKey0])
      return {
        runtimeAgentOrchestrationByPaneKey: has
          ? {}
          : {
              [ids.paneKey0]: {
                role: 'worker',
                taskId: `task-${step}`,
                dispatchId: `dispatch-${step}`,
                parentPaneKey: ids.paneKey1
              }
            }
      }
    })
    return 'orchestration'
  }

  if (allowUnsupported && rand() < 0.5) {
    useAppStore.setState((s) => {
      const hasEntry = Object.keys(s.migrationUnsupportedByPtyId).length > 0
      const migrationUnsupportedByPtyId: Record<string, MigrationUnsupportedPtyEntry> = hasEntry
        ? {}
        : {
            'pty-tab-plain': {
              ptyId: 'pty-tab-plain',
              worktreeId: ids.wtIds[0],
              tabId: 'tab-plain',
              paneKey: paneKeyForTab('tab-plain', 99),
              reason: 'legacy-numeric-pane-key',
              source: 'local',
              updatedAt: now
            }
          }
      return { migrationUnsupportedByPtyId }
    })
    return 'migration-unsupported'
  }

  if (rand() < 0.5) {
    useAppStore.setState((s) => ({
      tabsByWorktree: {
        ...s.tabsByWorktree,
        [ids.wtIds[0]]: (s.tabsByWorktree[ids.wtIds[0]] ?? []).map((t) => ({
          ...t,
          title: `plain-${step}`
        }))
      }
    }))
    return 'unannotated-tabs'
  }
  useAppStore.setState((s) => ({
    settings: s.settings
      ? { ...s.settings, tabAutoGenerateTitle: !s.settings.tabAutoGenerateTitle }
      : s.settings
  }))
  return 'generated-titles-setting'
}

const initialAppState = useAppStore.getState()

describe('activity-thread-projection property equivalence', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_NOW)
    useAppStore.setState(initialAppState, true)
  })

  afterEach(() => {
    vi.advanceTimersByTime(2_000)
    useAppStore.setState(initialAppState, true)
    vi.useRealTimers()
  })

  it.each([2, 5, 20261130])(
    'produces deep-equal ActivityThreadSnapshots and exact key order across 250 random mutations (seed=%i)',
    (seed) => {
      const rand = mulberry32(seed)
      const ids = seedPropertyStore()
      const unsubAll = subscribeActivityThreads('all', () => {})
      const unsubLive = subscribeActivityThreads('live', () => {})
      const directCache = createActivityEventBuildCache()

      let prevDirectBuild: ReturnType<typeof buildActivityEvents> | null = null
      let incrementalBuildCount = 0
      const nextDynamicId = { value: 20 }

      const verifyStep = (step: number, label: string): void => {
        const now = Date.now()
        for (const mode of ['all', 'live'] as const) {
          const inputs = getActivityThreadInputs(mode)
          const incremental = readActivityThreadSnapshot(mode, inputs)
          const full = fullRecomputeSnapshot(mode, inputs, now)
          expect(incremental, `seed=${seed} step=${step} (${label}, mode=${mode})`).toEqual(full)
        }
        const inputs = getActivityThreadInputs('all')
        const buildArgs = activityEventsArgsFromStoreData(inputs.storeData, inputs.chatNames, now)
        const incBuild = buildActivityEvents(buildArgs, directCache)
        const coldBuild = buildActivityEvents(buildArgs)
        expect(incBuild, `seed=${seed} step=${step} (${label}, direct)`).toEqual(coldBuild)
        expect(
          Object.keys(incBuild.liveAgentByPaneKey),
          `seed=${seed} step=${step} (${label}, liveAgentByPaneKey order)`
        ).toEqual(Object.keys(coldBuild.liveAgentByPaneKey))
        expect(
          Object.keys(incBuild.paneEntryByPaneKey),
          `seed=${seed} step=${step} (${label}, paneEntryByPaneKey order)`
        ).toEqual(Object.keys(coldBuild.paneEntryByPaneKey))

        // Full scans allocate fresh objects for all three fields; reusing any proves the incremental path ran.
        if (
          prevDirectBuild !== null &&
          (incBuild === prevDirectBuild ||
            incBuild.paneEntryByPaneKey === prevDirectBuild.paneEntryByPaneKey ||
            incBuild.liveAgentByPaneKey === prevDirectBuild.liveAgentByPaneKey ||
            incBuild.events === prevDirectBuild.events)
        ) {
          incrementalBuildCount += 1
        }
        prevDirectBuild = incBuild
      }

      const TOTAL_STEPS = 250
      const initialAll = readActivityThreadSnapshot('all', getActivityThreadInputs('all'))
      expect(initialAll.allThreads).toHaveLength(8)
      verifyStep(0, 'initial')

      for (let step = 1; step <= TOTAL_STEPS; step += 1) {
        const label = applyRandomPropertyStep({
          step,
          rand,
          ids,
          nextDynamicId,
          advanceTime: (ms) => vi.advanceTimersByTime(ms),
          // Keep migrationUnsupportedByPtyId off for the first 200 steps so the incremental path stays hot.
          allowUnsupported: step > 200
        })
        verifyStep(step, label)
      }

      // Guard against the incremental fast path silently falling back to full scans (30% floor leaves wide margin across seeds).
      expect(incrementalBuildCount).toBeGreaterThanOrEqual(Math.floor(TOTAL_STEPS * 0.3))

      unsubAll()
      unsubLive()
    }
  )

  it('matches cold events, both modes and inbox over 250 mutations starting with 95 panes', () => {
    const rand = mulberry32(46490)
    const ids = seedPropertyStore()
    const wt = ids.wtIds[0]
    const tabs = Array.from({ length: 87 }, (_, i) => makeTerminalTab(`extra-${i}`, wt, 'term'))
    const entries = tabs.map((tab, i): [string, AgentStatusEntry] => {
      const key = paneKeyForTab(tab.id)
      return [
        key,
        makeStatusEntry(key, {
          tabId: tab.id,
          worktreeId: wt,
          state: 'done',
          stateStartedAt: BASE_NOW - 10 - i
        })
      ]
    })
    useAppStore.setState((s) => ({
      tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [
        [wt, [...s.tabsByWorktree[wt], ...tabs]]
      ]),
      agentStatusByPaneKey: s.agentStatusByPaneKey.replace(entries),
      acknowledgedAgentsByPaneKey: Object.fromEntries(entries.map(([key]) => [key, BASE_NOW]))
    }))
    const cache = createActivityEventBuildCache()
    const nextDynamicId = { value: 100 }
    const stopAll = subscribeActivityThreads('all', () => {})
    const stopLive = subscribeActivityThreads('live', () => {})
    let titles = false
    const verify = (step: number, label: string) => {
      const raw = getActivityThreadInputs('all')
      const inputs = { ...raw, storeData: { ...raw.storeData, generatedTitlesEnabled: titles } }
      const args = activityEventsArgsFromStoreData(inputs.storeData, inputs.chatNames, Date.now())
      const context = `step ${step} ${label}`
      const incremental = buildActivityEvents(args, cache)
      const cold = buildActivityEvents(args)
      expect(incremental, context).toEqual(cold)
      expect(Object.keys(incremental.liveAgentByPaneKey)).toEqual(
        Object.keys(cold.liveAgentByPaneKey)
      )
      expect(Object.keys(incremental.paneEntryByPaneKey)).toEqual(
        Object.keys(cold.paneEntryByPaneKey)
      )
      const all = buildAgentPaneThreads({ ...cold, generatedTitlesEnabled: titles })
      expect(readActivityThreadSnapshot('all', inputs).allThreads, context).toEqual(all)
      expect(readActivityThreadSnapshot('live', inputs).allThreads, context).toEqual(
        fullRecomputeSnapshot('live', inputs, Date.now()).allThreads
      )
      const listed = new Set(all.map((t) => t.paneKey))
      const overflow = buildAgentPaneThreads({
        events: cold.readOverflow.filter((event) => !listed.has(event.entry.paneKey)),
        liveAgentByPaneKey: {},
        paneEntryByPaneKey: cold.paneEntryByPaneKey,
        generatedTitlesEnabled: titles
      })
      expect(readActivityInboxThreadSnapshot(inputs).allThreads, context).toEqual([
        ...all,
        ...overflow
      ])
    }
    try {
      expect(useAppStore.getState().agentStatusByPaneKey.size).toBe(95)
      verify(0, 'initial')
      for (let step = 1; step <= 250; step++) {
        if (step === 1 || step % 4 === 0) {
          const [key] = entries[Math.floor(rand() * 75)]
          updatePane(key, {
            state: step === 1 ? 'working' : STATES[Math.floor(rand() * 4)],
            updatedAt: Date.now(),
            stateStartedAt: BASE_NOW - Math.floor(rand() * 12),
            stateObservedAt: BASE_NOW - Math.floor(rand() * 100),
            stateHistory: []
          })
          verify(step, 'rank change')
        } else if (step % 7 === 0) {
          const start = Math.floor(rand() * 70)
          const batch = entries.slice(start, start + 4)
          useAppStore.setState((s) => ({
            agentStatusByPaneKey: s.agentStatusByPaneKey.replace(batch.map(([key]) => [key, null]))
          }))
          verify(step, 'batch deletion')
          useAppStore.setState((s) => ({
            agentStatusByPaneKey: s.agentStatusByPaneKey.replace(batch.toReversed())
          }))
          verify(step, 'batch insertion')
        } else if (step % 23 === 0) {
          titles = !titles
          verify(step, 'generated titles')
        } else {
          verify(
            step,
            applyRandomPropertyStep({
              step,
              rand,
              ids,
              nextDynamicId,
              allowUnsupported: false,
              advanceTime: (ms) => vi.advanceTimersByTime(ms)
            })
          )
        }
      }
    } finally {
      stopLive()
      stopAll()
    }
  })
})
