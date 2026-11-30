import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '@/store/record-transitions/keyed-record-transitions'
import { activityEventsArgsFromStoreData } from './use-agent-pane-thread-store-data'
import { makeStructuredChatTab, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { MigrationUnsupportedPtyEntry } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AgentStatusEntry,
  AgentStatusState
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { createActivityEventBuildCache } from '../events/activity-event-build-cache'
import { buildActivityEvents, type BuildActivityEventsArgs } from '../events/activity-event-builder'
import { hasFreshActivityLiveAgent } from '../events/activity-event-state'
import { buildAgentPaneThreads } from './activity-thread-builder'
import {
  getActivityThreadInputs,
  readActivityThreadSnapshot,
  subscribeActivityThreads,
  type ActivityThreadInputs,
  type ActivityThreadMode,
  type ActivityThreadSnapshot
} from './activity-thread-projection'

const BASE_NOW = 1_700_000_000_000
const REMOTE_ENV_ID = 'env-remote-1'
const REMOTE_HOST_ID = toRuntimeExecutionHostId(REMOTE_ENV_ID)

function paneKeyForTab(tabId: string, leafIndex = 1): string {
  const hex = leafIndex.toString(16).padStart(12, '0')
  return makePaneKey(tabId, `00000000-0000-4000-8000-${hex}`)
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function makeRepo(id: string, displayName: string, executionHostId?: ExecutionHostId): Repo {
  return {
    id,
    path: `/repos/${id}`,
    displayName,
    badgeColor: '#6366f1',
    addedAt: BASE_NOW - 100_000,
    ...(executionHostId ? { executionHostId } : {})
  }
}

function makeWorktree(
  id: string,
  repoId: string,
  displayName: string,
  overrides: Partial<Worktree> = {}
): Worktree {
  return {
    id,
    repoId,
    path: `/repos/${repoId}/${displayName}`,
    head: 'abc1234',
    branch: displayName,
    isBare: false,
    isMainWorktree: false,
    displayName,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: BASE_NOW - 10_000,
    ...overrides
  }
}

function makeTerminalTab(
  id: string,
  worktreeId: string,
  title: string,
  overrides: Partial<TerminalTab> = {}
): TerminalTab {
  return {
    id,
    ptyId: `pty-${id}`,
    worktreeId,
    title,
    customTitle: null,
    color: null,
    isPinned: false,
    sortOrder: 0,
    createdAt: BASE_NOW - 50_000,
    ...overrides
  }
}

function makeStatusEntry(
  paneKey: string,
  overrides: Partial<AgentStatusEntry> = {}
): AgentStatusEntry {
  return {
    state: 'working',
    prompt: `prompt for ${paneKey}`,
    updatedAt: BASE_NOW - 1_000,
    stateStartedAt: BASE_NOW - 2_000,
    agentType: 'claude',
    paneKey,
    terminalTitle: 'claude',
    stateHistory: [],
    ...overrides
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

const initialAppState = useAppStore.getState()

describe('activity-thread-projection incremental equivalence', () => {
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

  it('produces deep-equal ActivityThreadSnapshots against full rebuilds across random mutation sequences', () => {
    const rand = mulberry32(20261130)
    const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]

    const repoLocal = makeRepo('repo-local', 'Local Repo', LOCAL_EXECUTION_HOST_ID)
    const repoRemote = makeRepo('repo-remote', 'Remote Repo', REMOTE_HOST_ID)
    const repoSharedLocal = makeRepo('repo-shared', 'Shared Local', LOCAL_EXECUTION_HOST_ID)
    const repoSharedRemote = makeRepo('repo-shared', 'Shared Remote', REMOTE_HOST_ID)

    const wtIds = ['repo-local::/wt/0', 'repo-local::/wt/1', 'repo-shared::/wt/twin']
    const folderId = 'folder-1'
    const folderWtId = `folder:${folderId}`

    const initialWorktreesByRepo: Record<string, Worktree[]> = {
      'repo-local': [
        makeWorktree(wtIds[0], 'repo-local', 'alpha', { hostId: LOCAL_EXECUTION_HOST_ID }),
        makeWorktree(wtIds[1], 'repo-local', 'beta', { hostId: LOCAL_EXECUTION_HOST_ID })
      ],
      'repo-shared': [
        makeWorktree(wtIds[2], 'repo-shared', 'twin-local', { hostId: LOCAL_EXECUTION_HOST_ID }),
        makeWorktree(wtIds[2], 'repo-shared', 'twin-remote', { hostId: REMOTE_HOST_ID })
      ],
      'repo-remote': []
    }
    const initialFolders: FolderWorkspace[] = [
      {
        id: folderId,
        projectGroupId: 'group-1',
        folderPath: '/folders/f1',
        name: 'Folder One',
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        createdAt: BASE_NOW - 50_000,
        updatedAt: BASE_NOW - 10_000,
        lastActivityAt: BASE_NOW - 10_000,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      }
    ]

    const tabsByWorktree: Record<string, TerminalTab[]> = {
      [wtIds[0]]: [
        makeTerminalTab('tab-0', wtIds[0], '⠋ task 0'),
        makeTerminalTab('tab-plain', wtIds[0], 'shell')
      ],
      [wtIds[1]]: [makeTerminalTab('tab-1', wtIds[1], 'claude 1')],
      [wtIds[2]]: [makeTerminalTab('tab-2', wtIds[2], 'claude twin')],
      [folderWtId]: [makeTerminalTab('tab-folder', folderWtId, 'folder term')]
    }
    const unifiedTabsByWorktree: Record<string, Tab[]> = {
      [wtIds[0]]: [
        makeUnifiedTab({
          id: 'ut-0',
          entityId: 'tab-0',
          worktreeId: wtIds[0],
          groupId: 'g-0',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          label: '⠋ task 0'
        }),
        makeUnifiedTab({
          id: 'ut-plain',
          entityId: 'tab-plain',
          worktreeId: wtIds[0],
          groupId: 'g-0',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          label: 'shell'
        }),
        makeStructuredChatTab({
          id: 'chat-tab-0',
          entityId: 'session-0',
          worktreeId: wtIds[0],
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          label: 'Chat 0'
        })
      ],
      [wtIds[1]]: [
        makeUnifiedTab({
          id: 'ut-1',
          entityId: 'tab-1',
          worktreeId: wtIds[1],
          groupId: 'g-1',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          label: 'claude 1'
        })
      ],
      [wtIds[2]]: [
        makeUnifiedTab({
          id: 'ut-2',
          entityId: 'tab-2',
          worktreeId: wtIds[2],
          groupId: 'g-2',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          label: 'claude twin'
        })
      ],
      [folderWtId]: [
        makeUnifiedTab({
          id: 'ut-folder',
          entityId: 'tab-folder',
          worktreeId: folderWtId,
          groupId: 'g-f',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          label: 'folder term'
        })
      ]
    }
    const chatKey0 = chatPaneKey('session-0')
    const ptyIdsByTabId: Record<string, string[]> = {
      'tab-0': ['pty-tab-0'],
      'tab-1': ['pty-tab-1'],
      'tab-2': ['pty-tab-2'],
      'tab-folder': ['pty-tab-folder']
    }

    const paneKey0 = paneKeyForTab('tab-0', 1)
    const paneKey0Split = paneKeyForTab('tab-0', 5)
    const paneKey1 = paneKeyForTab('tab-1', 2)
    const paneKey2 = paneKeyForTab('tab-2', 3)
    const paneKeyFolder = paneKeyForTab('tab-folder', 4)

    const initialStatuses = acceptedAgentStatuses([
      [paneKey0, makeStatusEntry(paneKey0, { tabId: 'tab-0', worktreeId: wtIds[0] })],
      [
        paneKey0Split,
        makeStatusEntry(paneKey0Split, {
          tabId: 'tab-0',
          worktreeId: wtIds[0],
          stateHistory: [
            {
              state: 'done',
              prompt: 'prior split turn',
              startedAt: BASE_NOW - 15_000,
              observedAt: BASE_NOW - 15_000
            }
          ]
        })
      ],
      [
        paneKey1,
        makeStatusEntry(paneKey1, {
          tabId: 'tab-1',
          worktreeId: wtIds[1],
          state: 'done',
          stateHistory: [
            {
              state: 'done',
              prompt: 'old turn',
              startedAt: BASE_NOW - 20_000,
              observedAt: BASE_NOW - 20_000
            }
          ]
        })
      ],
      [
        paneKey2,
        makeStatusEntry(paneKey2, { tabId: 'tab-2', worktreeId: wtIds[2], state: 'waiting' })
      ],
      [
        paneKeyFolder,
        makeStatusEntry(paneKeyFolder, {
          tabId: 'tab-folder',
          worktreeId: folderWtId,
          state: 'blocked'
        })
      ],
      [chatKey0, makeStatusEntry(chatKey0, { worktreeId: wtIds[0], structuredHostOwned: true })]
    ])

    useAppStore.setState({
      repos: [repoLocal, repoRemote, repoSharedLocal, repoSharedRemote],
      worktreesByRepo: initialWorktreesByRepo,
      folderWorkspaces: initialFolders,
      tabsByWorktree,
      unifiedTabsByWorktree,
      ptyIdsByTabId,
      agentStatusByPaneKey: initialStatuses,
      acknowledgedAgentsByPaneKey: {},
      activityClearedAtByPaneKey: {},
      migrationUnsupportedByPtyId: {}
    })

    const unsubAll = subscribeActivityThreads('all', () => {})
    const unsubLive = subscribeActivityThreads('live', () => {})

    const assertSnapshotsEqual = (step: number, label: string): void => {
      const now = Date.now()
      for (const mode of ['all', 'live'] as const) {
        const inputs = getActivityThreadInputs(mode)
        const incremental = readActivityThreadSnapshot(mode, inputs)
        const full = fullRecomputeSnapshot(mode, inputs, now)
        expect(incremental, `step ${step} (${label}, mode=${mode})`).toEqual(full)
      }
    }

    const initialAll = readActivityThreadSnapshot('all', getActivityThreadInputs('all'))
    expect(initialAll.allThreads).toHaveLength(6)
    assertSnapshotsEqual(0, 'initial')

    const states: readonly AgentStatusState[] = ['working', 'waiting', 'blocked', 'done']
    const spinnerFrames = ['⠋', '⠙', '⠹', '⠸']
    let nextDynamicId = 10

    for (let step = 1; step <= 180; step++) {
      const now = Date.now()
      const op = Math.floor(rand() * 14)
      let label = ''

      if (op === 0) {
        // Title-only addressed tab update (including non-agent tabs for the 0-dirty fast path)
        label = 'title-only'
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
          const title = `${pick(spinnerFrames)} step-${step}`
          const nextBucket = bucket.map((item, idx) =>
            idx === tabIndex ? { ...item, title } : item
          )
          const nextTabs = replaceTabBuckets(s.tabsByWorktree, [[wtId, nextBucket]])
          const unifiedBucket = s.unifiedTabsByWorktree[wtId]
          const nextUnified = unifiedBucket
            ? replaceTabBuckets(s.unifiedTabsByWorktree, [
                [
                  wtId,
                  unifiedBucket.map((u) =>
                    u.contentType === 'terminal' && u.entityId === tab.id
                      ? { ...u, label: title }
                      : u
                  )
                ]
              ])
            : s.unifiedTabsByWorktree
          return { tabsByWorktree: nextTabs, unifiedTabsByWorktree: nextUnified }
        })
      } else if (op === 1) {
        // Decorative runtime pane title write (should not trigger rebuild)
        label = 'decorative-title'
        useAppStore.setState((s) => ({
          runtimePaneTitlesByTabId: replaceRecordEntries<Record<number, string>>(
            s.runtimePaneTitlesByTabId,
            [['tab-0', { ...s.runtimePaneTitlesByTabId['tab-0'], 1: `⠙ frame-${step}` }]]
          )
        }))
      } else if (op === 2) {
        // Status transition on an existing pane
        label = 'status-update'
        useAppStore.setState((s) => {
          const keys = Array.from(s.agentStatusByPaneKey.keys())
          if (keys.length === 0) {
            return s
          }
          const paneKey = pick(keys)
          const existing = s.agentStatusByPaneKey.get(paneKey)!
          const nextState = pick(states)
          const nextEntry: AgentStatusEntry = {
            ...existing,
            state: nextState,
            prompt: `prompt-${step}`,
            updatedAt: now,
            stateStartedAt: now - 500,
            stateObservedAt: now - 500,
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
          return {
            agentStatusByPaneKey: s.agentStatusByPaneKey.replace([[paneKey, nextEntry]])
          }
        })
      } else if (op === 3) {
        // Add a brand-new worktree + terminal tab + status
        label = 'add-worktree'
        const id = nextDynamicId++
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
                state: pick(states),
                updatedAt: now,
                stateStartedAt: now - 100
              })
            ]
          ])
        }))
      } else if (op === 4) {
        // Remove a dynamic worktree or pane
        label = 'remove-worktree'
        useAppStore.setState((s) => {
          const removable = Object.keys(s.tabsByWorktree).filter((id) => id.includes('/wt/dyn-'))
          if (removable.length === 0) {
            return s
          }
          const wtId = pick(removable)
          const tabs = s.tabsByWorktree[wtId] ?? []
          const tabIds = new Set(tabs.map((t) => t.id))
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
      } else if (op === 5) {
        // Repo rename
        label = 'repo-rename'
        useAppStore.setState((s) => {
          const targetIdx = Math.floor(rand() * s.repos.length)
          const nextRepos = s.repos.map((repo, index) =>
            index === targetIdx ? { ...repo, displayName: `${repo.id}-v${step}` } : repo
          )
          return { repos: nextRepos }
        })
      } else if (op === 6) {
        // Host change on twin workspace tab (in-place addressed bucket write)
        label = 'host-change'
        useAppStore.setState((s) => {
          const twinWt = wtIds[2]
          const unified = s.unifiedTabsByWorktree[twinWt]
          if (!unified?.length) {
            return s
          }
          const currentHost = unified[0].executionHostId
          const nextHost =
            currentHost === LOCAL_EXECUTION_HOST_ID ? REMOTE_HOST_ID : LOCAL_EXECUTION_HOST_ID
          return {
            unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [
              [twinWt, [{ ...unified[0], executionHostId: nextHost }, ...unified.slice(1)]]
            ])
          }
        })
      } else if (op === 7) {
        // Acknowledge or clear a pane
        label = 'ack-or-clear'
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
      } else if (op === 8) {
        // PTY liveness toggle
        label = 'pty-liveness'
        useAppStore.setState((s) => {
          const tabId = pick(['tab-0', 'tab-1', 'tab-2', 'tab-folder'])
          const alive = (s.ptyIdsByTabId[tabId]?.length ?? 0) > 0
          return {
            ptyIdsByTabId: replaceRecordEntries(s.ptyIdsByTabId, [
              [tabId, alive ? null : [`pty-${tabId}`]]
            ])
          }
        })
      } else if (op === 9) {
        // Folder workspace rename (exercises resolveWorktreeInputs invalidation)
        label = 'folder-rename'
        useAppStore.setState((s) => ({
          folderWorkspaces: s.folderWorkspaces.map((folder) =>
            folder.id === folderId ? { ...folder, name: `Folder v${step}` } : folder
          )
        }))
      } else if (op === 10) {
        // Advance clock past freshness boundary + bump agentStatusEpoch
        label = 'clock-advance'
        vi.advanceTimersByTime(rand() < 0.5 ? 5_000 : AGENT_STATUS_STALE_AFTER_MS + 1_000)
        useAppStore.setState((s) => ({ agentStatusEpoch: s.agentStatusEpoch + 1 }))
      } else if (op === 11) {
        // Toggle migration-unsupported PTY entry (exercises unsupported sweep)
        label = 'migration-unsupported'
        useAppStore.setState((s) => {
          const hasEntry = Object.keys(s.migrationUnsupportedByPtyId).length > 0
          const migrationUnsupportedByPtyId: Record<string, MigrationUnsupportedPtyEntry> = hasEntry
            ? {}
            : {
                'pty-tab-plain': {
                  ptyId: 'pty-tab-plain',
                  worktreeId: wtIds[0],
                  tabId: 'tab-plain',
                  paneKey: paneKeyForTab('tab-plain', 99),
                  reason: 'legacy-numeric-pane-key',
                  source: 'local',
                  updatedAt: now
                }
              }
          return { migrationUnsupportedByPtyId }
        })
      } else if (op === 12) {
        // Toggle runtime orchestration context on a pane
        label = 'orchestration'
        useAppStore.setState((s) => {
          const has = Boolean(s.runtimeAgentOrchestrationByPaneKey[paneKey0])
          return {
            runtimeAgentOrchestrationByPaneKey: has
              ? {}
              : {
                  [paneKey0]: {
                    role: 'worker',
                    taskId: `task-${step}`,
                    dispatchId: `dispatch-${step}`,
                    parentPaneKey: paneKey1
                  }
                }
          }
        })
      } else {
        // Unannotated tabsByWorktree replacement or generatedTitlesEnabled toggle
        label = 'unannotated-or-setting'
        if (rand() < 0.5) {
          useAppStore.setState((s) => ({
            tabsByWorktree: {
              ...s.tabsByWorktree,
              [wtIds[0]]: s.tabsByWorktree[wtIds[0]].map((t) => ({
                ...t,
                title: `plain-${step}`
              }))
            }
          }))
        } else {
          useAppStore.setState((s) => ({
            settings: s.settings
              ? { ...s.settings, tabAutoGenerateTitle: !s.settings.tabAutoGenerateTitle }
              : s.settings
          }))
        }
      }

      assertSnapshotsEqual(step, label)
    }

    unsubAll()
    unsubLive()
  })

  it('does not notify activity subscribers or churn inputs on decorative title and unrelated store writes', () => {
    const wtId = 'repo-1::/wt/1'
    const paneKey = paneKeyForTab('tab-1', 1)
    useAppStore.setState({
      repos: [makeRepo('repo-1', 'Repo 1', LOCAL_EXECUTION_HOST_ID)],
      worktreesByRepo: {
        'repo-1': [makeWorktree(wtId, 'repo-1', 'main', { hostId: LOCAL_EXECUTION_HOST_ID })]
      },
      tabsByWorktree: {
        [wtId]: [makeTerminalTab('tab-1', wtId, '⠋ working')]
      },
      unifiedTabsByWorktree: {
        [wtId]: [
          makeUnifiedTab({
            id: 'ut-1',
            entityId: 'tab-1',
            worktreeId: wtId,
            groupId: 'g-1',
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            label: '⠋ working'
          })
        ]
      },
      ptyIdsByTabId: { 'tab-1': ['pty-tab-1'] },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [paneKey, makeStatusEntry(paneKey, { tabId: 'tab-1', worktreeId: wtId, state: 'working' })]
      ])
    })

    let allNotifications = 0
    let liveNotifications = 0
    const unsubAll = subscribeActivityThreads('all', () => {
      allNotifications += 1
    })
    const unsubLive = subscribeActivityThreads('live', () => {
      liveNotifications += 1
    })

    const beforeInputs = getActivityThreadInputs('all')
    const beforeSnapshot = readActivityThreadSnapshot('all', beforeInputs)
    expect(beforeSnapshot.allThreads).toHaveLength(1)

    // Decorative title writes and sortEpoch bumps must not notify or replace inputs.
    for (let i = 0; i < 5; i += 1) {
      useAppStore.setState((s) => ({
        runtimePaneTitlesByTabId: replaceRecordEntries<Record<number, string>>(
          s.runtimePaneTitlesByTabId,
          [['tab-1', { 1: `⠙ frame ${i}` }]]
        ),
        sortEpoch: s.sortEpoch + 1
      }))
    }
    expect(allNotifications).toBe(0)
    expect(liveNotifications).toBe(0)
    expect(getActivityThreadInputs('all')).toBe(beforeInputs)

    // A real status write must notify and update the snapshot.
    useAppStore.setState((s) => ({
      agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
        [
          paneKey,
          makeStatusEntry(paneKey, {
            tabId: 'tab-1',
            worktreeId: wtId,
            state: 'waiting',
            prompt: 'needs approval'
          })
        ]
      ])
    }))
    expect(allNotifications).toBe(1)
    expect(liveNotifications).toBe(1)
    const afterInputs = getActivityThreadInputs('all')
    expect(afterInputs).not.toBe(beforeInputs)
    const afterSnapshot = readActivityThreadSnapshot('all', afterInputs)
    expect(afterSnapshot.allThreads[0].currentAgentState).toBe('waiting')

    unsubAll()
    unsubLive()
  })

  it('invalidates persistent ownerCache for untracked resolveWorktree, interrupted builds, and decay boundaries', () => {
    const cache = createActivityEventBuildCache()
    const wtId = 'repo-1::/wt/1'
    const repo = makeRepo('repo-1', 'Repo 1', LOCAL_EXECUTION_HOST_ID)
    const repoMap = new Map([[repo.id, repo]])
    const tab = makeTerminalTab('tab-1', wtId, 'claude')
    const paneKey = paneKeyForTab('tab-1', 1)
    const tabsByWorktree: Record<string, TerminalTab[]> = { [wtId]: [tab] }
    const statuses = acceptedAgentStatuses([
      [
        paneKey,
        makeStatusEntry(paneKey, {
          tabId: 'tab-1',
          worktreeId: wtId,
          state: 'working',
          updatedAt: BASE_NOW,
          stateStartedAt: BASE_NOW
        })
      ]
    ])

    let dynamicDisplayName = 'initial-name'
    let shouldThrow = false
    const untrackedResolver = (): Worktree => {
      if (shouldThrow) {
        throw new Error('simulated failure')
      }
      return makeWorktree(wtId, repo.id, dynamicDisplayName)
    }

    const makeArgs = (now: number): BuildActivityEventsArgs => ({
      chatNames: new Map(),
      agentStatusByPaneKey: statuses,
      tabsByWorktree,
      ptyIdsByTabId: { 'tab-1': ['pty-tab-1'] },
      worktreeMap: new Map(),
      repoMap,
      repos: [repo],
      resolveWorktree: untrackedResolver,
      acknowledgedAgentsByPaneKey: {},
      now
    })

    const first = buildActivityEvents(makeArgs(BASE_NOW), cache)
    expect(first.events[0].worktree.displayName).toBe('initial-name')

    // Untracked resolveWorktree (without resolveWorktreeInputs) must never return stale owners.
    dynamicDisplayName = 'updated-name'
    const second = buildActivityEvents(makeArgs(BASE_NOW), cache)
    expect(second.events[0].worktree.displayName).toBe('updated-name')
    expect(second).toEqual(buildActivityEvents(makeArgs(BASE_NOW)))

    // Interrupted build mid-flight must not corrupt the next build.
    shouldThrow = true
    expect(() => buildActivityEvents(makeArgs(BASE_NOW), cache)).toThrow('simulated failure')
    shouldThrow = false
    dynamicDisplayName = 'recovered-name'
    const recovered = buildActivityEvents(makeArgs(BASE_NOW), cache)
    expect(recovered.events[0].worktree.displayName).toBe('recovered-name')
    expect(recovered).toEqual(buildActivityEvents(makeArgs(BASE_NOW)))

    // Decay boundary: fresh at exact deadline, unverifiable 1ms past, fresh again if clock moves back.
    const exactDeadline = BASE_NOW + AGENT_STATUS_STALE_AFTER_MS
    const atDeadline = buildActivityEvents(makeArgs(exactDeadline), cache)
    expect(atDeadline.liveAgentByPaneKey[paneKey]?.state).toBe('working')
    expect(atDeadline).toEqual(buildActivityEvents(makeArgs(exactDeadline)))

    const pastDeadline = buildActivityEvents(makeArgs(exactDeadline + 1), cache)
    expect(pastDeadline.liveAgentByPaneKey[paneKey]?.state).toBe('unverifiable')
    expect(pastDeadline).toEqual(buildActivityEvents(makeArgs(exactDeadline + 1)))

    const rewound = buildActivityEvents(makeArgs(BASE_NOW + 10), cache)
    expect(rewound.liveAgentByPaneKey[paneKey]?.state).toBe('working')
    expect(rewound).toEqual(buildActivityEvents(makeArgs(BASE_NOW + 10)))
  })
})
