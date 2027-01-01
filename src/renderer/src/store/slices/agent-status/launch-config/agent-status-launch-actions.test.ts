import { retirePaneLaunchNote } from './agent-status-launch-config'
import { collectSleepingAgentSessionRecordsForWorktree } from '../sleep-recovery/agent-status-recovery-collection'
import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import type { SleepingAgentLaunchConfig } from '#shared/agent-session/lifecycle/agent-session-resume'
import { acceptedAgentStatuses } from '../status-ownership/accepted-agent-statuses'

vi.mock('@/components/tab-bar/session-actions/tab-session-history-switch', () => ({
  resolvePaneResumeInNewChatOffer: () => 'available'
}))

const leafId = '11111111-1111-4111-8111-111111111111'
const paneKey = `tab-a:${leafId}`
const routing = { tabId: 'tab-a', worktreeId: 'wt-a' }
const bypass = { agentArgs: '--dangerously-skip-permissions', agentEnv: { LAUNCH: 'new' } }
const teams = { agentCommand: 'orca claude-teams', agentArgs: '', agentEnv: { LAUNCH: 'old' } }

const savedRow = () => useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]

function register(launchToken: string, launchConfig: SleepingAgentLaunchConfig): void {
  useAppStore.getState().registerAgentLaunchConfig(paneKey, launchConfig, {
    agentType: 'claude',
    launchToken,
    tabId: 'tab-a',
    leafId
  })
}

function report(
  id: string,
  updatedAt: number,
  metadata: { launchToken: string; launchConfig?: SleepingAgentLaunchConfig | null }
): void {
  useAppStore
    .getState()
    .setAgentStatus(
      paneKey,
      { state: 'working', prompt: 'go', agentType: 'claude' },
      undefined,
      { updatedAt },
      routing,
      { ...metadata, providerSession: { key: 'session_id', id } }
    )
}

beforeEach(() => {
  useAppStore.setState({
    agentStatusByPaneKey: acceptedAgentStatuses(),
    agentConversationsByPaneKey: {},
    agentLaunchConfigByPaneKey: {},
    sleepingAgentSessionsByPaneKey: {},
    tabsByWorktree: { 'wt-a': [makeTab({ id: 'tab-a', worktreeId: 'wt-a' })] }
  })
})

it.each([
  { earlier: 'launched with its own settings', launchConfig: teams },
  { earlier: 'that ran no launch', launchConfig: null }
])('a new launch leaves the saved row of a session $earlier alone', ({ launchConfig }) => {
  report('session-old', 1000, { launchToken: 'token-old', launchConfig })
  const before = savedRow()
  expect(before?.launchConfig).toEqual(launchConfig ?? undefined)

  register('token-new', bypass)

  expect(savedRow()).toBe(before)
})

it('a launch reaches the saved row when its session reports, and outlives sleep and a resume', () => {
  register('token-1', bypass)
  report('session-a', 1000, { launchToken: 'token-1' })
  expect(savedRow()?.launchConfig).toEqual(bypass)

  useAppStore.getState().captureSleepingAgentSessionsByWorktree('wt-a', [paneKey])
  expect(savedRow()?.launchConfig).toEqual(bypass)

  const resumed = { ...bypass, agentEnv: { LAUNCH: 'resumed' } }
  register('token-2', resumed)
  expect(savedRow()?.launchConfig).toEqual(bypass)
  report('session-a', 2000, { launchToken: 'token-2' })
  expect(savedRow()?.launchConfig).toEqual(resumed)
})

it('resumes the copy after /clear and quit, without carrying it to a new launch', async () => {
  const { resolveCliChatResumeSource } =
    await import('@/components/tab-bar/session-actions/cli-chat-resume-source')
  const { readRuntimeStatuses } =
    await import('@/store/slices/runtime-status/views/runtime-status-owner')
  const source = () =>
    resolveCliChatResumeSource(useAppStore.getState(), readRuntimeStatuses(), {
      tab: { id: routing.tabId, worktreeId: routing.worktreeId }
    })
  const copy = { ...teams, agentCopy: 'claude.work' }
  const launch = { launchToken: 'token-1', launchConfig: copy }
  report('before', 1000, launch)
  expect(source()).toMatchObject({ providerSessionId: 'before', agentCopy: 'claude.work' })
  report('after', 2000, launch)
  expect(source()).toMatchObject({ providerSessionId: 'after', agentCopy: 'claude.work' })
  useAppStore.setState({
    agentStatusByPaneKey: acceptedAgentStatuses(),
    sleepingAgentSessionsByPaneKey: {},
    agentLaunchConfigByPaneKey: {}
  })
  expect(source()).toMatchObject({ providerSessionId: 'after', agentCopy: 'claude.work' })
  report('next', 3000, { launchToken: 'token-2', launchConfig: teams })
  expect(source()?.providerSessionId).toBe('next')
  expect(source()?.agentCopy).toBeUndefined()
})

it.each(['opencode', 'opencode2', 'devin', 'muse'] as const)(
  'keeps the sleeping %s recipe but only carries its account into an unattested resume',
  (agentType) => {
    const providerSession = { key: 'session_id' as const, id: 'ses_12345678901234567890123456' }
    const store = useAppStore.getState()
    const launchConfig = {
      agentCommand: 'custom',
      agentArgs: '--model x',
      agentEnv: { ORCA_DATA_ACCOUNT_ID: 'account-a', OTHER: 'drop' }
    }
    store.setAgentStatus(
      paneKey,
      { state: 'done', prompt: '', agentType },
      undefined,
      { updatedAt: 1000 },
      routing,
      { providerSession, launchConfig }
    )
    store.captureSleepingAgentSessionsByWorktree('wt-a', [paneKey])
    expect(savedRow()?.launchConfig).toEqual(launchConfig)
    store.setAgentStatus(
      paneKey,
      { state: 'done', prompt: '', agentType },
      undefined,
      { updatedAt: 2000 },
      routing,
      { providerSession, launchConfig: null }
    )
    expect(savedRow()?.launchConfig).toEqual(launchConfig)
    const state = useAppStore.getState()
    expect(state.agentStatusByPaneKey.get(paneKey)?.launchAttested).toBe(false)
    const records = collectSleepingAgentSessionRecordsForWorktree(state, 'wt-a', {
      captureMode: 'completed-agent-hibernation'
    })
    const account = {
      agentArgs: '',
      agentEnv: { ORCA_DATA_ACCOUNT_ID: 'account-a' }
    }
    expect(records[paneKey]?.launchConfig).toEqual(account)
    expect(
      retirePaneLaunchNote(state, paneKey).sleepingAgentSessionsByPaneKey?.[paneKey]?.launchConfig
    ).toEqual(account)
  }
)
