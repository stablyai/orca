import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import { syncCustomCliProcessConfigs } from '#shared/agent-status/process/custom-cli-process-registry'
import { getProviderSessionClaimKey } from '#shared/agent-session/lifecycle/resume/sleeping-record-legacy-pane-key'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/structured-agent-session-projection'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import {
  setWindowOwnershipSnapshot,
  workspaceIdentityForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import {
  buildPaneAccountRestartStartup,
  resolveAgentAccountRestartResumeStartup
} from '../accounts/agent-account-restart-startup'
import { resumeSleepingAgentSessionsForWorktree } from './resume-sleeping-agent-session'

const initialAppStoreState = useAppStore.getState()
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const PANE_KEY = makePaneKey('tab-1', LEAF_ID)
const MINUTE = 60_000
const THIRTY_ONE_MINUTES = 31 * MINUTE

function staleRecord(
  overrides: Partial<SleepingAgentSessionRecord> = {}
): SleepingAgentSessionRecord {
  return {
    paneKey: PANE_KEY,
    tabId: 'tab-1',
    worktreeId: 'wt-1',
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'sess-1' },
    prompt: 'finish the task',
    state: 'working',
    origin: 'quit',
    capturedAt: 1 + THIRTY_ONE_MINUTES,
    updatedAt: 1,
    ...overrides
  }
}

function terminalTab(id: string, worktreeId: string): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId,
    title: 'shell',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

/** Sweeps wt-1 while a live pane claims the record's conversation; returns what is left of it. */
function sweepUnderSkippedClaim(
  record: SleepingAgentSessionRecord,
  tabs: readonly TerminalTab[]
): SleepingAgentSessionRecord | undefined {
  useAppStore.setState({
    tabsByWorktree: {
      'wt-1': tabs.filter((tab) => tab.worktreeId === 'wt-1'),
      'wt-2': tabs.filter((tab) => tab.worktreeId === 'wt-2')
    },
    sleepingAgentSessionsByPaneKey: { [record.paneKey]: record }
  })
  const launched = resumeSleepingAgentSessionsForWorktree('wt-1', {
    suppressNavigation: true,
    skipClaimKeys: new Set([getProviderSessionClaimKey(record)])
  })
  expect(launched).toBe(0)
  return useAppStore.getState().sleepingAgentSessionsByPaneKey[record.paneKey]
}

describe('stale sleeping records whose conversation is claimed by a live pane', () => {
  afterEach(() => {
    vi.useRealTimers()
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    useAppStore.setState(initialAppStoreState, true)
  })

  it('clears the record when no workspace has its tab (#23391)', () => {
    expect(sweepUnderSkippedClaim(staleRecord(), [terminalTab('tab-live', 'wt-1')])).toBeUndefined()
  })

  it.each([
    ['its tab still exists', staleRecord(), [terminalTab('tab-1', 'wt-1')]],
    ['its tab moved to another workspace', staleRecord(), [terminalTab('tab-1', 'wt-2')]],
    [
      'only its recorded tab id drifted',
      staleRecord({ tabId: 'tab-drifted' }),
      [terminalTab('tab-1', 'wt-1')]
    ],
    ['it is not stale', staleRecord({ capturedAt: 1 }), []],
    [
      'it belongs to a structured session',
      staleRecord({
        paneKey: makePaneKey(structuredAgentSessionTabId('sess-1'), LEAF_ID),
        tabId: structuredAgentSessionTabId('sess-1')
      }),
      []
    ]
  ])('keeps the record when %s', (_case, record, tabs) => {
    expect(sweepUnderSkippedClaim(record, tabs)).toBe(record)
  })

  it('keeps the record when another window shows its tab', () => {
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [workspaceIdentityForRenderer('wt-1', 'local')]: [
          { windowKey: 'win-tabs', tabIds: ['tab-1'] }
        ]
      }
    })
    const record = staleRecord()

    expect(sweepUnderSkippedClaim(record, [])).toBe(record)
  })

  it('starts no second writer while a custom Claude agent runs the conversation', () => {
    syncCustomCliProcessConfigs([
      { id: 'claude-work', name: 'Work', command: 'claude', args: [], hookPreset: 'claude-hooks' }
    ])
    const livePaneKey = makePaneKey('tab-live', LEAF_ID)
    useAppStore.setState({
      agentStatusByPaneKey: acceptedAgentStatuses([
        [
          livePaneKey,
          {
            state: 'working',
            prompt: '',
            updatedAt: 1,
            stateStartedAt: 1,
            stateHistory: [],
            agentType: 'claude-work',
            paneKey: livePaneKey,
            worktreeId: 'wt-1',
            providerSession: { key: 'session_id', id: 'sess-1' }
          }
        ]
      ]),
      tabsByWorktree: { 'wt-1': [terminalTab('tab-live', 'wt-1')] },
      sleepingAgentSessionsByPaneKey: { [PANE_KEY]: staleRecord({ capturedAt: 1 }) }
    })
    try {
      expect(resumeSleepingAgentSessionsForWorktree('wt-1', { suppressNavigation: true })).toBe(0)
      expect(useAppStore.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeUndefined()
    } finally {
      syncCustomCliProcessConfigs([])
    }
  })

  it('forgets a record captured while its tab was open, and capture does not restore it (#23391)', () => {
    const start = 1_767_225_600_000
    const { captureAllSleepingAgentSessions } = useAppStore.getState()
    const recordOfPane = (): SleepingAgentSessionRecord | undefined =>
      useAppStore.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]
    vi.useFakeTimers()
    vi.setSystemTime(start + MINUTE)
    useAppStore.setState({
      agentStatusByPaneKey: acceptedAgentStatuses([
        [
          PANE_KEY,
          {
            state: 'working',
            prompt: 'finish the task',
            updatedAt: start,
            stateStartedAt: start,
            stateHistory: [],
            agentType: 'claude',
            paneKey: PANE_KEY,
            worktreeId: 'wt-1',
            providerSession: { key: 'session_id', id: 'sess-1' }
          }
        ]
      ]),
      tabsByWorktree: { 'wt-1': [terminalTab('tab-1', 'wt-1'), terminalTab('tab-live', 'wt-1')] }
    })
    captureAllSleepingAgentSessions('periodic')
    expect(recordOfPane()).toMatchObject({ tabId: 'tab-1', capturedAt: start + MINUTE })

    vi.setSystemTime(start + 40 * MINUTE)
    useAppStore.setState({ tabsByWorktree: { 'wt-1': [terminalTab('tab-live', 'wt-1')] } })
    captureAllSleepingAgentSessions('periodic')
    resumeSleepingAgentSessionsForWorktree('wt-1', {
      suppressNavigation: true,
      skipClaimKeys: new Set([getProviderSessionClaimKey(staleRecord())])
    })
    expect(recordOfPane()).toBeUndefined()

    captureAllSleepingAgentSessions('periodic')
    expect(recordOfPane()).toBeUndefined()
  })
})

describe('restoring a workspace with a deleted copy', () => {
  afterEach(() => {
    useAppStore.setState(initialAppStoreState, true)
    vi.unstubAllGlobals()
  })
  function seed() {
    vi.stubGlobal('window', {
      api: {},
      setTimeout,
      clearTimeout,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {}
    })
    const now = Date.now()
    const missing = staleRecord({
      capturedAt: now,
      updatedAt: now,
      launchConfig: { agentCopy: 'claude.gone', agentArgs: '', agentEnv: {} }
    })
    const other = staleRecord({
      capturedAt: now + 1,
      updatedAt: now + 1,
      tabId: 'tab-2',
      paneKey: makePaneKey('tab-2', LEAF_ID),
      providerSession: { key: 'session_id', id: 'sess-2' }
    })
    useAppStore.setState({
      settings: { ...getDefaultSettings('/tmp'), agentCopies: [] },
      tabsByWorktree: { 'wt-1': [] },
      sleepingAgentSessionsByPaneKey: { [missing.paneKey]: missing, [other.paneKey]: other }
    })
  }
  it('wakes the other conversation and keeps the unavailable record', () => {
    seed()
    expect(resumeSleepingAgentSessionsForWorktree('wt-1', { suppressNavigation: true })).toBe(1)
    const state = useAppStore.getState()
    expect(state.sleepingAgentSessionsByPaneKey[PANE_KEY]?.launchConfig?.agentCopy).toBe(
      'claude.gone'
    )
    expect(
      Object.values(state.pendingStartupByTabId).map((start) => start.resumeProviderSession?.id)
    ).toEqual(['sess-2'])
  })
  it.each(['codex', 'antigravity'] as const)(
    'never replaces a deleted %s copy with a fresh base agent on account restart',
    (agent) => {
      seed()
      const tabId = 'copy-tab'
      const paneKey = makePaneKey(tabId, LEAF_ID)
      const agentCopy = `${agent}.gone`
      const restart = () =>
        buildPaneAccountRestartStartup(agent, {
          worktreeId: 'wt-1',
          tabId,
          leafId: LEAF_ID
        })
      useAppStore.setState({
        sleepingAgentSessionsByPaneKey: {
          [paneKey]: staleRecord({
            tabId,
            paneKey,
            agent,
            providerSession: {
              key: agent === 'codex' ? 'session_id' : 'conversation_id',
              id: 'saved'
            },
            launchConfig: { agentCopy, agentArgs: '', agentEnv: {} }
          })
        },
        tabsByWorktree: { 'wt-1': [{ ...terminalTab(tabId, 'wt-1'), launchAgent: agent }] }
      })
      expect(restart()).toBeNull()
      useAppStore.setState({
        settings: {
          ...getDefaultSettings('/tmp'),
          agentCopies: [{ agent, id: agentCopy, name: 'Work' }]
        }
      })
      expect(restart()?.resumeProviderSession?.id).toBe('saved')
    }
  )
  it('keeps a Codex copy on account restart before the first conversation', () => {
    const agent = 'codex'
    seed()
    const tabId = 'fresh-tab'
    const worktreeId = 'wt-1'
    const paneKey = makePaneKey(tabId, LEAF_ID)
    const agentCopy = `${agent}.work`
    const launchConfig = {
      agentCopy,
      agentCommand: 'work-cli --quiet',
      agentArgs: '--quiet',
      agentEnv: { MODE: 'work' }
    }
    const restart = () =>
      buildPaneAccountRestartStartup(agent, { worktreeId, tabId, leafId: LEAF_ID })
    useAppStore.setState({
      settings: {
        ...getDefaultSettings('/tmp'),
        agentCopies: [{ agent, id: agentCopy, name: 'Work' }]
      },
      tabsByWorktree: {
        [worktreeId]: [
          { ...terminalTab(tabId, worktreeId), launchAgent: agent, launchAgentCopy: agentCopy }
        ]
      }
    })
    useAppStore.getState().registerAgentLaunchConfig(paneKey, launchConfig, {
      agentType: agent,
      tabId,
      leafId: LEAF_ID
    })
    expect(restart()).toMatchObject({
      command: launchConfig.agentCommand,
      env: launchConfig.agentEnv,
      launchConfig
    })
  })
  it.each(['codex', 'antigravity'] as const)(
    'refuses a deleted %s copy before the first conversation on account restart',
    (agent) => {
      seed()
      const tabId = 'deleted-fresh-tab'
      const worktreeId = 'wt-1'
      const agentCopy = `${agent}.gone`
      useAppStore.setState({
        tabsByWorktree: {
          [worktreeId]: [
            { ...terminalTab(tabId, worktreeId), launchAgent: agent, launchAgentCopy: agentCopy }
          ]
        }
      })
      useAppStore
        .getState()
        .registerAgentLaunchConfig(
          makePaneKey(tabId, LEAF_ID),
          { agentCopy, agentCommand: 'old-cli', agentArgs: '', agentEnv: {} },
          { agentType: agent, tabId, leafId: LEAF_ID }
        )
      expect(
        buildPaneAccountRestartStartup(agent, { worktreeId, tabId, leafId: LEAF_ID })
      ).toBeNull()
    }
  )
  it('excludes only the deleted copy from an account switch', () => {
    seed()
    const restart = (tabId: string) =>
      resolveAgentAccountRestartResumeStartup('claude', {
        worktreeId: 'wt-1',
        tabId,
        leafId: LEAF_ID
      })
    expect(restart('tab-1')).toBeNull()
    expect(restart('tab-2')?.resumeProviderSession?.id).toBe('sess-2')
  })
})
