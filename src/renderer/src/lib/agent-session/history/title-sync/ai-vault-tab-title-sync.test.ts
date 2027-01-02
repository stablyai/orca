import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { AI_VAULT_SESSION_TITLE_REFRESH_RUNTIME_CAPABILITY } from '#shared/ai-vault/contracts/ai-vault-runtime-capabilities'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import { useAppStore } from '@/store/index'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'
import { areAgentsQuietForTitleRefresh } from './ai-vault-tab-title-freshness'
import { startAiVaultTabTitleSync } from './ai-vault-tab-title-sync'

const NOW = 1_800_000_000_000
const LEAF = '11111111-1111-4111-8111-111111111111'
const WT = 'r1::/app'
const PANE = `tab-1:${LEAF}`

const rows = (overrides: Partial<AgentStatusEntry> = {}) => {
  const at = NOW - 180_000
  const row: AgentStatusEntry = {
    state: 'done',
    prompt: '',
    updatedAt: at,
    stateStartedAt: at,
    agentType: 'claude',
    paneKey: PANE,
    tabId: 'tab-1',
    worktreeId: WT,
    stateHistory: [],
    providerSession: { key: 'session_id', id: 's1' },
    ...overrides
  }
  return acceptedAgentStatuses([[PANE, row]])
}

const tab = (aiVaultTitle?: AppState['tabsByWorktree'][string][number]['aiVaultTitle']) => ({
  id: 'tab-1',
  ptyId: null,
  worktreeId: WT,
  title: '',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 0,
  ...(aiVaultTitle ? { aiVaultTitle } : {})
})

const pairedStatuses = (capabilities: RuntimeCapability[]): RuntimeStatuses =>
  new Map([
    [
      'env1',
      {
        checkedAt: NOW,
        status: {
          runtimeId: 'env1',
          rendererGraphEpoch: 1,
          graphStatus: 'ready',
          authoritativeWindowId: 1,
          liveTabCount: 1,
          liveLeafCount: 1,
          capabilities
        }
      }
    ]
  ])

const pairedRepo: AppState['repos'][number] = {
  id: 'r1',
  displayName: 'app',
  path: '/app',
  badgeColor: '#000',
  addedAt: 0,
  executionHostId: 'runtime:env1'
}

afterEach(() => vi.useRealTimers())

it('asks once while untouched, paces skipped passes at 20 s and resumes on input', async () => {
  vi.useFakeTimers({ now: NOW })
  const state = {
    ...useAppStore.getInitialState(),
    tabsByWorktree: { [WT]: [tab()] },
    agentStatusByPaneKey: rows()
  }
  let quiet = true
  const delays: number[] = []
  const resolve = vi.fn(async () => ({ titles: [] }))
  const stop = startAiVaultTabTitleSync({
    getState: () => state,
    readStatuses: () => new Map(),
    isInputQuiet: () => quiet,
    subscribe: () => () => {},
    subscribeLiveTitles: () => () => {},
    setTimer: (run, delay) => (delays.push(delay), setTimeout(run, delay)),
    resolveSessionTitles: resolve
  })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(resolve).toHaveBeenCalledTimes(1)
  expect(delays).toEqual([20_000, 20_000, 20_000, 20_000])
  quiet = false
  await vi.advanceTimersByTimeAsync(20_000)
  expect(resolve).toHaveBeenCalledTimes(2)
  stop()
})

it('re-checks an older paired host in 20 s after a quiet skip and unpauses on host connect', async () => {
  vi.useFakeTimers({ now: NOW })
  let quiet = true
  let statuses: RuntimeStatuses = pairedStatuses([])
  const state: AppState = {
    ...useAppStore.getInitialState(),
    repos: [pairedRepo],
    tabsByWorktree: {
      [WT]: [tab({ agent: 'claude', sessionId: 's1', title: 'old', kind: 'named' })]
    },
    agentStatusByPaneKey: rows()
  }
  const delays: number[] = []
  const resolve = vi.fn(async () => ({ titles: [] }))
  const stopOld = startAiVaultTabTitleSync({
    getState: () => state,
    readStatuses: () => statuses,
    isInputQuiet: () => quiet,
    subscribe: () => () => {},
    subscribeLiveTitles: () => () => {},
    setTimer: (run, delay) => (delays.push(delay), setTimeout(run, delay)),
    resolveSessionTitles: resolve
  })
  await vi.advanceTimersByTimeAsync(300_000)
  expect(resolve).toHaveBeenCalledTimes(1)
  expect(delays.at(-1)).toBe(20_000)
  quiet = false
  await vi.advanceTimersByTimeAsync(20_000)
  expect(resolve).toHaveBeenCalledTimes(2)
  stopOld()

  let notify:
    | ((s: AppState, p: AppState, st: RuntimeStatuses, pst: RuntimeStatuses) => void)
    | undefined
  statuses = new Map()
  quiet = true
  const sleepState: AppState = {
    ...useAppStore.getInitialState(),
    repos: [pairedRepo],
    tabsByWorktree: { [WT]: [tab()] },
    sleepingAgentSessionsByPaneKey: {
      [PANE]: {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: WT,
        agent: 'claude',
        providerSession: { key: 'session_id', id: 's1' },
        prompt: '',
        state: 'done',
        capturedAt: 1,
        updatedAt: 1,
        origin: 'quit'
      }
    }
  }
  const resolveSleep = vi.fn(async () => ({ titles: [] }))
  const stopSleep = startAiVaultTabTitleSync({
    getState: () => sleepState,
    readStatuses: () => statuses,
    isInputQuiet: () => quiet,
    subscribe: (listener) => ((notify = listener), () => {}),
    subscribeLiveTitles: () => () => {},
    resolveSessionTitles: resolveSleep
  })
  await vi.advanceTimersByTimeAsync(150_000)
  expect(resolveSleep).toHaveBeenCalledTimes(1)
  const prev = statuses
  statuses = pairedStatuses([AI_VAULT_SESSION_TITLE_REFRESH_RUNTIME_CAPABILITY])
  notify?.(sleepState, sleepState, statuses, prev)
  await vi.advanceTimersByTimeAsync(0)
  expect(resolveSleep).toHaveBeenCalledTimes(2)
  stopSleep()
})

it.each([
  ['long working turn', { state: 'working' }, false],
  ['watching a background command', { state: 'working', workingMode: 'monitoring' }, true],
  [
    'paired clock ahead',
    { updatedAt: NOW + 600_000, mirroredEvidenceReceivedAt: NOW - 180_000 },
    true
  ],
  ['paired clock behind', { mirroredEvidenceReceivedAt: NOW - 30_000 }, false]
] as const)('%s', (_name, overrides, quiet) => {
  expect(areAgentsQuietForTitleRefresh(rows(overrides), NOW)).toBe(quiet)
})
