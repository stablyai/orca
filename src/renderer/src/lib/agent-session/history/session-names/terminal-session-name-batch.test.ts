// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { startTerminalSessionNameSync } from './terminal-session-name-sync'
import {
  batchTerminalSessionNameWrites,
  getSavedTerminalSessionName,
  getTerminalSessionNameEntry,
  refreshTerminalSessionNames,
  saveTerminalSessionName,
  TERMINAL_SESSION_NAMES_STORAGE_KEY,
  terminalSessionNameKey
} from './terminal-session-names'

function save(sessionId: string, title: string): void {
  saveTerminalSessionName({
    executionHostId: 'local',
    sessionId,
    agent: 'claude',
    tabId: `tab-${sessionId}`,
    title
  })
}

function writeFromOtherWindow(
  sessionId: string,
  title: string,
  savedAt: number,
  owner: { tabId?: string; usedAt?: number } = {}
): void {
  const stored = JSON.parse(localStorage.getItem(TERMINAL_SESSION_NAMES_STORAGE_KEY) ?? '{}')
  stored[terminalSessionNameKey('local', sessionId)] = {
    title,
    agent: 'claude',
    tabId: owner.tabId ?? 'tab-other-window',
    savedAt,
    ...(owner.usedAt === undefined ? {} : { usedAt: owner.usedAt })
  }
  localStorage.setItem(TERMINAL_SESSION_NAMES_STORAGE_KEY, JSON.stringify(stored))
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
  refreshTerminalSessionNames()
})

describe('batched terminal session name writes', () => {
  it('reads names another window saved once the batch makes its first change', () => {
    save('s', 'Mine')
    // Another window renames the session; nothing here listens for storage events.
    writeFromOtherWindow('s', 'Theirs', 4_000_000_000_000)

    batchTerminalSessionNameWrites(() => {
      save('unrelated', 'Other')
      expect(getSavedTerminalSessionName('local', 'claude', 's')).toBe('Theirs')
    })

    expect(getSavedTerminalSessionName('local', 'claude', 's')).toBe('Theirs')
  })

  it('keeps a newer name another window saves while the batch is still open', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)

    batchTerminalSessionNameWrites(() => {
      save('s', 'Mine')
      // Another window names the same session later, before this batch commits.
      writeFromOtherWindow('s', 'Theirs', 2_000)
    })

    expect(getSavedTerminalSessionName('local', 'claude', 's')).toBe('Theirs')
  })

  it('keeps a newer name another window saves while a held handoff of the older name waits', () => {
    vi.useFakeTimers()
    vi.setSystemTime(100)
    save('s', 'Old')

    vi.setSystemTime(300)
    batchTerminalSessionNameWrites(() => {
      // The same name moves to another tab: not a newer name, so it keeps its naming time.
      saveTerminalSessionName({
        executionHostId: 'local',
        sessionId: 's',
        agent: 'claude',
        tabId: 'tab-moved',
        title: 'Old'
      })
      writeFromOtherWindow('s', 'New', 200)
    })

    expect(getSavedTerminalSessionName('local', 'claude', 's')).toBe('New')
  })

  it('keeps the naming time storage holds when a held handoff commits over the same name', () => {
    vi.useFakeTimers()
    vi.setSystemTime(100)
    save('s', 'Old')

    vi.setSystemTime(300)
    batchTerminalSessionNameWrites(() => {
      saveTerminalSessionName({
        executionHostId: 'local',
        sessionId: 's',
        agent: 'claude',
        tabId: 'tab-moved',
        title: 'Old'
      })
      // Another window saves the same name with a later naming time before this batch commits.
      writeFromOtherWindow('s', 'Old', 200)
    })

    expect(getTerminalSessionNameEntry('local', 's')).toMatchObject({
      title: 'Old',
      tabId: 'tab-moved',
      savedAt: 200
    })
  })

  it('holds no save that storage already matched, so a later handoff from another window stands', () => {
    vi.useFakeTimers()
    vi.setSystemTime(100)
    save('s', 'Name')
    // Another window moves the name to its tab B; this window's copy still says its own tab.
    writeFromOtherWindow('s', 'Name', 100, { tabId: 'tab-b', usedAt: 200 })

    vi.setSystemTime(300)
    batchTerminalSessionNameWrites(() => {
      // Same name for B: storage already says so, so this changes nothing.
      saveTerminalSessionName({
        executionHostId: 'local',
        sessionId: 's',
        agent: 'claude',
        tabId: 'tab-b',
        title: 'Name'
      })
      // Before this batch ends, another window hands the name to tab C.
      writeFromOtherWindow('s', 'Name', 100, { tabId: 'tab-c', usedAt: 250 })
    })

    const stored = JSON.parse(localStorage.getItem(TERMINAL_SESSION_NAMES_STORAGE_KEY) ?? '{}')
    expect(stored[terminalSessionNameKey('local', 's')].tabId).toBe('tab-c')
  })

  it('does not bring back a declined held save after a refused write', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)

    batchTerminalSessionNameWrites(() => {
      save('s', 'Mine')
      save('u', 'Unrelated')
      writeFromOtherWindow('s', 'Theirs', 2_000)
      vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
        throw new Error('quota')
      })
    })
    // The other window then clears the name; this window's next write must not restore it.
    const stored = JSON.parse(localStorage.getItem(TERMINAL_SESSION_NAMES_STORAGE_KEY) ?? '{}')
    delete stored[terminalSessionNameKey('local', 's')]
    localStorage.setItem(TERMINAL_SESSION_NAMES_STORAGE_KEY, JSON.stringify(stored))
    save('v', 'Later')

    expect(getSavedTerminalSessionName('local', 'claude', 's')).toBeNull()
  })
})

describe('a named tab whose session is swapped', () => {
  const LEAF = '00000000-0000-4000-8000-000000000001'
  const PANE = `tab-1:${LEAF}`

  function runSession(id: string): void {
    useAppStore.setState({
      agentStatusByPaneKey: acceptedAgentStatuses([
        [
          PANE,
          {
            state: 'done',
            prompt: '',
            updatedAt: 1,
            stateStartedAt: 1,
            agentType: 'claude',
            paneKey: PANE,
            tabId: 'tab-1',
            worktreeId: 'wt-1',
            providerSession: { key: 'session_id', id },
            stateHistory: []
          }
        ]
      ])
    })
  }

  const tabName = () => useAppStore.getState().tabsByWorktree['wt-1'][0].customTitle
  const savedName = (id: string) => getSavedTerminalSessionName('local', 'claude', id)
  const rename = (name: string) => useAppStore.getState().setTabCustomTitle('tab-1', name)
  let passes: (() => void)[] = []
  let retitles: (() => void)[] = []
  let recheck: (() => void) | null = null
  let now = 0
  let stop = () => {}

  function runPasses(): void {
    while (passes.length > 0) {
      passes.splice(0).forEach((run) => run())
    }
  }

  /** Runs passes and lets main apply the retitles they ask for. */
  function settle(): void {
    runPasses()
    while (retitles.length > 0) {
      retitles.splice(0).forEach((apply) => apply())
      runPasses()
    }
  }

  beforeEach(() => {
    passes = []
    retitles = []
    recheck = null
    now = Date.now()
    useAppStore.setState({
      activeWorktreeId: 'wt-1',
      activeWorkspaceExecutionHostId: 'local',
      tabsByWorktree: {
        'wt-1': [
          {
            id: 'tab-1',
            ptyId: null,
            worktreeId: 'wt-1',
            title: 'claude',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 0
          }
        ]
      },
      terminalLayoutsByTabId: {
        'tab-1': {
          root: { type: 'leaf', leafId: LEAF },
          activeLeafId: LEAF,
          expandedLeafId: null
        }
      },
      getKnownWorktreeById: (id: string) =>
        id === 'wt-1' ? makeWorktree({ id, repoId: 'repo-1', path: '/repo' }) : undefined
    })
    runSession('first')
    stop = startTerminalSessionNameSync({
      getState: useAppStore.getState,
      subscribe: useAppStore.subscribe,
      retitleTab: (tabId, title) =>
        retitles.push(() =>
          useAppStore
            .getState()
            .setTabCustomTitle(tabId, title, { recordInteraction: false, followsSession: true })
        ),
      scheduleReconcile: (callback) => {
        passes.push(callback)
        return () => {}
      },
      now: () => now,
      setTimer: (callback) => {
        recheck = callback
        const timer = setTimeout(() => {}, 0)
        clearTimeout(timer)
        return timer
      },
      clearTimer: () => {
        recheck = null
      }
    })
    settle()
    rename('Auth work')
    settle()
  })

  afterEach(() => {
    stop()
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('keeps each name with its own session through /clear and /resume', () => {
    runSession('cleared')
    settle()
    expect(tabName()).toBeNull()
    expect(savedName('cleared')).toBeNull()
    expect(savedName('first')).toBe('Auth work')

    runSession('first')
    settle()
    expect(tabName()).toBe('Auth work')
    expect(savedName('first')).toBe('Auth work')
  })

  it.each([null, 'Beta'])(
    'keeps the saved name when resumed before the retitle to %s lands',
    (other) => {
      runSession('second')
      settle()
      if (other) {
        rename(other)
        settle()
      }
      runSession('first')
      settle()

      runSession('second')
      runPasses()
      runSession('first')
      runPasses()
      expect(retitles).toHaveLength(1)
      settle()

      expect(tabName()).toBe('Auth work')
      expect(savedName('first')).toBe('Auth work')
      expect(savedName('second')).toBe(other)
    }
  )

  it('asks again instead of saving the old name when main never applied the retitle', () => {
    runSession('cleared')
    runPasses()
    retitles = []
    now += 30_000
    recheck?.()
    settle()
    expect(tabName()).toBeNull()
    expect(savedName('cleared')).toBeNull()
  })

  it('does not save the old name on the new session when the tab closes first', () => {
    runSession('cleared')
    useAppStore.setState({ tabsByWorktree: { 'wt-1': [] } })
    settle()
    expect(savedName('cleared')).toBeNull()
    expect(savedName('first')).toBe('Auth work')
  })

  it('takes the name another window gave the session it resumes', () => {
    runSession('second')
    settle()
    rename('Old')
    settle()
    runSession('first')
    settle()
    writeFromOtherWindow('second', 'New', 4_000_000_000_000)
    runSession('second')
    settle()
    expect(tabName()).toBe('New')
    expect(savedName('second')).toBe('New')
  })

  it('keeps both names when another window renames the session the tab is leaving', () => {
    runSession('second')
    settle()
    rename('Beta')
    settle()
    runSession('first')
    settle()
    writeFromOtherWindow('first', 'Updated', 4_000_000_000_000)
    runSession('second')
    settle()
    expect(tabName()).toBe('Beta')
    expect(savedName('second')).toBe('Beta')
    expect(savedName('first')).toBe('Updated')
  })

  it.each([0, 30_000])('stays cleared after resuming a same-named session, %i ms on', (wait) => {
    now += wait
    writeFromOtherWindow('second', 'Auth work', 1, { tabId: 'tab-2' })
    const [tab] = useAppStore.getState().tabsByWorktree['wt-1']
    useAppStore.setState({
      tabsByWorktree: { 'wt-1': [tab, { ...tab, id: 'tab-2', customTitle: 'Auth work' }] }
    })
    runSession('second')
    settle()
    useAppStore.getState().setTabCustomTitle('tab-1', null)
    settle()
    expect(tabName()).toBeNull()
  })

  it('forgets only the current session name when the tab name is cleared', () => {
    runSession('second')
    settle()
    rename('Beta')
    settle()
    useAppStore.getState().setTabCustomTitle('tab-1', null)
    settle()
    expect(savedName('second')).toBeNull()
    expect(savedName('first')).toBe('Auth work')
  })
})
