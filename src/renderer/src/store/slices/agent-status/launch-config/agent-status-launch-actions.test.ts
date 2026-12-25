import { retirePaneLaunchNote } from './agent-status-launch-config'
import { beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import type { SleepingAgentLaunchConfig } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { acceptedAgentStatuses } from '../status-ownership/accepted-agent-statuses'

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

it.each([bypass, null])(
  'a report borrowing an ID cannot bind or retire its launch',
  (launchConfig) => {
    const store = useAppStore.getState()
    const update = (updatedAt: number, metadata: Parameters<typeof store.setAgentStatus>[5]) =>
      store.setAgentStatus(
        paneKey,
        { state: 'working', prompt: 'go', agentType: 'copilot' },
        undefined,
        { updatedAt },
        routing,
        metadata
      )
    update(1000, {
      launchToken: 'A',
      launchConfig: teams,
      providerSession: { key: 'session_id', id: 'old' }
    })
    store.registerAgentLaunchConfig(paneKey, bypass, {
      agentType: 'copilot',
      launchToken: 'B',
      tabId: routing.tabId,
      leafId
    })
    update(2000, { launchToken: 'B', launchConfig })
    expect(savedRow()).toMatchObject({ providerSession: { id: 'old' }, launchConfig: teams })
    expect(
      useAppStore.getState().agentLaunchConfigByPaneKey[paneKey]?.identity.providerSession
    ).toBeUndefined()
  }
)

it('a paired retirement clears only the matching conversation and leaves a newer launch alone', () => {
  report('old', 1000, { launchToken: 'A', launchConfig: teams })
  register('B', bypass)
  const store = useAppStore.getState()
  const entry = store.agentStatusByPaneKey.get(paneKey)
  if (!entry) {
    throw new Error('missing conversation')
  }
  const other = retirePaneLaunchNote(store, {
    ...entry,
    providerSession: { key: 'session_id', id: 'other' }
  })
  expect(other.sleepingAgentSessionsByPaneKey).toBeUndefined()
  const own = retirePaneLaunchNote(store, entry)
  expect(own.sleepingAgentSessionsByPaneKey?.[paneKey]?.providerSession.id).toBe('old')
  expect(own.sleepingAgentSessionsByPaneKey?.[paneKey]?.launchConfig).toBeUndefined()
  expect(own.agentLaunchConfigByPaneKey).toBeUndefined()
})
