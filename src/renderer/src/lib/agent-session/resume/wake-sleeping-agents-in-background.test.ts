import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { phoneWakeReport } from '../../../../../shared/workspace/lifecycle/workspace-sleep'

type LayoutNode =
  | { type: 'leaf'; leafId: string }
  | {
      type: 'split'
      direction: 'horizontal' | 'vertical'
      ratio: number
      first: LayoutNode
      second: LayoutNode
    }

const storeState: {
  workspaceSessionReady: boolean
  activeWorktreeId: string | null
  sleepingAgentSessionsByPaneKey: Record<string, SleepingAgentSessionRecord>
  tabsByWorktree: Record<string, { id: string; worktreeId: string; ptyId: string | null }[]>
  terminalLayoutsByTabId: Record<
    string,
    { root: LayoutNode; activeLeafId: string; ptyIdsByLeafId: Record<string, string> }
  >
  ptyIdsByTabId: Record<string, string[]>
  sshConnectionStates: Map<string, unknown>
} = vi.hoisted(() => ({
  workspaceSessionReady: true,
  activeWorktreeId: null,
  sleepingAgentSessionsByPaneKey: {},
  tabsByWorktree: {},
  terminalLayoutsByTabId: {},
  ptyIdsByTabId: {},
  sshConnectionStates: new Map()
}))

const mocks = vi.hoisted(() => ({
  dispatchHibernatedAgentWake: vi.fn(),
  requestBackgroundTerminalWorktreeMount: vi.fn(),
  resumeSleepingAgentSessionsForWorktree: vi.fn(() => 0),
  gateWorktreeAgentActivation: vi.fn(async () => 0),
  resolveActivationPtyListScope: vi.fn(() => null)
}))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => storeState,
    subscribe: () => () => {}
  }
}))
vi.mock('@/store/terminals/agent-pane-sleep-in-flight', () => ({
  waitForAgentPaneSleep: async () => {}
}))
vi.mock('./hibernated-agent-wake-owners', () => ({
  dispatchHibernatedAgentWake: mocks.dispatchHibernatedAgentWake
}))
vi.mock('@/components/terminal/workspace-mounting/background-terminal-worktree-mount', () => ({
  requestBackgroundTerminalWorktreeMount: mocks.requestBackgroundTerminalWorktreeMount
}))
vi.mock('./resume-sleeping-agent-session', () => ({
  resumeSleepingAgentSessionsForWorktree: mocks.resumeSleepingAgentSessionsForWorktree
}))
vi.mock('../../workspace/activation/worktree-agent-activation-gate', () => ({
  gateWorktreeAgentActivation: mocks.gateWorktreeAgentActivation
}))
vi.mock('../../workspace/activation/worktree-activation-pty-inventory', () => ({
  resolveActivationPtyListScope: mocks.resolveActivationPtyListScope
}))

import {
  createBackgroundSleepingAgentWakeDispatcher,
  wakeSleepingAgentsForWorktreeInBackground
} from './wake-sleeping-agents-in-background'

const WORKTREE = 'repo::/wt'

function hibernatedRecord(
  index: number,
  overrides: Partial<SleepingAgentSessionRecord> = {}
): SleepingAgentSessionRecord {
  const tabId = `tab-${index}`
  const leafId = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
  const paneKey = `${tabId}:${leafId}`
  return {
    paneKey,
    tabId,
    worktreeId: WORKTREE,
    agent: 'claude',
    providerSession: { key: 'session_id', id: `session-${index}` },
    prompt: '',
    state: 'done',
    origin: 'worktree-sleep',
    capturedAt: 100 + index,
    updatedAt: 100 + index,
    ...overrides
  }
}

function registerPreservedTab(record: SleepingAgentSessionRecord, explicitLeafId?: string): void {
  const tabId = record.tabId!
  const leafId = explicitLeafId ?? record.paneKey.slice(tabId.length + 1)
  storeState.tabsByWorktree[WORKTREE] = [
    ...(storeState.tabsByWorktree[WORKTREE] ?? []),
    { id: tabId, worktreeId: WORKTREE, ptyId: null }
  ]
  storeState.terminalLayoutsByTabId[tabId] = {
    root: { type: 'leaf', leafId },
    activeLeafId: leafId,
    ptyIdsByLeafId: { [leafId]: `pty-dead-${tabId}` }
  }
}

describe('wakeSleepingAgentsForWorktreeInBackground (#55562)', () => {
  beforeEach(() => {
    storeState.workspaceSessionReady = true
    storeState.sleepingAgentSessionsByPaneKey = {}
    storeState.tabsByWorktree = {}
    storeState.terminalLayoutsByTabId = {}
    storeState.ptyIdsByTabId = {}
    vi.clearAllMocks()
  })

  it('does not wake or background-mount completed hibernated panes (stable or legacy numeric) on whole-workspace mobile open', () => {
    for (let i = 1; i <= 18; i += 1) {
      const record = hibernatedRecord(i)
      storeState.sleepingAgentSessionsByPaneKey[record.paneKey] = record
      registerPreservedTab(record)
    }
    const legacyDone = hibernatedRecord(19, { paneKey: 'tab-19:1', tabId: 'tab-19' })
    storeState.sleepingAgentSessionsByPaneKey[legacyDone.paneKey] = legacyDone
    registerPreservedTab(legacyDone, '11111111-1111-4111-8111-111111111119')

    wakeSleepingAgentsForWorktreeInBackground(WORKTREE)

    expect(mocks.dispatchHibernatedAgentWake).not.toHaveBeenCalled()
    expect(mocks.requestBackgroundTerminalWorktreeMount).not.toHaveBeenCalled()
    expect(mocks.resumeSleepingAgentSessionsForWorktree).not.toHaveBeenCalled()
    expect(mocks.gateWorktreeAgentActivation).not.toHaveBeenCalled()
  })

  it('wakes mounted unfinished quit records (including legacy numeric keys) without waking completed hibernations', () => {
    const doneHibernated = hibernatedRecord(1)
    const unfinishedQuit = hibernatedRecord(2, { origin: 'quit', state: 'working' })
    const legacyLeaf = '22222222-2222-4222-8222-222222222222'
    const legacyQuit = hibernatedRecord(3, {
      paneKey: 'tab-3:1',
      tabId: 'tab-3',
      origin: 'quit',
      state: 'working'
    })
    storeState.sleepingAgentSessionsByPaneKey = {
      [doneHibernated.paneKey]: doneHibernated,
      [unfinishedQuit.paneKey]: unfinishedQuit,
      [legacyQuit.paneKey]: legacyQuit
    }
    registerPreservedTab(doneHibernated)
    registerPreservedTab(unfinishedQuit)
    registerPreservedTab(legacyQuit, legacyLeaf)

    wakeSleepingAgentsForWorktreeInBackground(WORKTREE)

    expect(mocks.dispatchHibernatedAgentWake).toHaveBeenCalledTimes(2)
    expect(mocks.dispatchHibernatedAgentWake).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: WORKTREE, paneKey: unfinishedQuit.paneKey })
    )
    expect(mocks.dispatchHibernatedAgentWake).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: WORKTREE, paneKey: 'tab-3:1' })
    )
    expect(mocks.requestBackgroundTerminalWorktreeMount).not.toHaveBeenCalled()
  })

  it('dispatches legacy numeric keys directly so sparse live pane IDs never wake a completed sibling', () => {
    const leafA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const leafB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const legacySlot2Quit = hibernatedRecord(10, {
      paneKey: 'tab-split:2',
      tabId: 'tab-split',
      origin: 'quit',
      state: 'working'
    })
    const completedB = hibernatedRecord(11, {
      paneKey: `tab-split:${leafB}`,
      tabId: 'tab-split',
      origin: 'worktree-sleep',
      state: 'done'
    })
    storeState.sleepingAgentSessionsByPaneKey = {
      [legacySlot2Quit.paneKey]: legacySlot2Quit,
      [completedB.paneKey]: completedB
    }
    storeState.tabsByWorktree[WORKTREE] = [{ id: 'tab-split', worktreeId: WORKTREE, ptyId: null }]
    storeState.terminalLayoutsByTabId['tab-split'] = {
      root: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', leafId: leafA },
        second: { type: 'leaf', leafId: leafB }
      },
      activeLeafId: leafA,
      ptyIdsByLeafId: {}
    }

    wakeSleepingAgentsForWorktreeInBackground(WORKTREE)

    expect(mocks.dispatchHibernatedAgentWake).toHaveBeenCalledTimes(1)
    expect(mocks.dispatchHibernatedAgentWake).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: WORKTREE, paneKey: 'tab-split:2' })
    )
  })

  it('keeps targeted single-pane mailbox wakes working and declines workspace-sleep records', async () => {
    const hibernated = hibernatedRecord(1)
    const workspaceSlept = hibernatedRecord(2, { restoreOnTabOpenOnly: true })
    storeState.sleepingAgentSessionsByPaneKey = {
      [hibernated.paneKey]: hibernated,
      [workspaceSlept.paneKey]: workspaceSlept
    }
    registerPreservedTab(hibernated)
    registerPreservedTab(workspaceSlept)

    const dispatcher = createBackgroundSleepingAgentWakeDispatcher()
    expect(await dispatcher.request(WORKTREE, hibernated.paneKey)).toBe(true)
    expect(mocks.requestBackgroundTerminalWorktreeMount).toHaveBeenCalledWith({
      worktreeId: WORKTREE,
      tabIds: [hibernated.tabId],
      wakePaneKey: hibernated.paneKey
    })
    expect(await dispatcher.request(WORKTREE, workspaceSlept.paneKey)).toBe(false)
    dispatcher.dispose()
  })

  it('reports not-applicable on headless activation when only completed hibernated agents exist', () => {
    const doneHibernated = hibernatedRecord(1)
    const runningWorkspaceSleep = hibernatedRecord(2, { state: 'working' })
    const legacyRunning = hibernatedRecord(3, { origin: undefined, state: 'working' })

    expect(phoneWakeReport({ [doneHibernated.paneKey]: doneHibernated }, WORKTREE, false)).toBe(
      'not-applicable'
    )
    expect(
      phoneWakeReport({ [runningWorkspaceSleep.paneKey]: runningWorkspaceSleep }, WORKTREE, false)
    ).toBe('requested')
    expect(phoneWakeReport({ [legacyRunning.paneKey]: legacyRunning }, WORKTREE, false)).toBe(
      'unsupported-headless'
    )
  })
})
