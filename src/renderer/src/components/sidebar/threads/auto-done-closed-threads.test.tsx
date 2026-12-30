// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SavedThread } from './thread-record'
import { useAutoDoneClosedThreads, type AutoDoneTabsStore } from './auto-done-closed-threads'

afterEach(() => {
  vi.useRealTimers()
})

type Opened = {
  visible: ReadonlySet<string>
  records: ReadonlyMap<string, SavedThread>
}

type Args = {
  enabled: boolean
  opened: Opened
  closed: SavedThread[]
  store: AutoDoneTabsStore
  sentTabs: ReadonlyMap<string, string>
  ready: boolean
  saving: ReadonlySet<string>
}

const record = (overrides: Partial<SavedThread> = {}): SavedThread => ({
  key: 'k1',
  host: 'local',
  workspace: 'w',
  agent: 'claude',
  title: 'thread',
  at: 1,
  chat: null,
  provider: null,
  pane: 'tab-1:leaf',
  ...overrides
})

const terminalStore = (tabId: string): AutoDoneTabsStore => ({
  tabsByWorktree: { w: [{ id: tabId }] },
  activityTabs: {},
  structuredTabs: []
})

const closedStore: AutoDoneTabsStore = {
  tabsByWorktree: {},
  activityTabs: {},
  structuredTabs: []
}

const open = (row: SavedThread): Opened => ({
  visible: new Set([row.key]),
  records: new Map([[row.pane, row]])
})

const none: Opened = { visible: new Set(), records: new Map() }

function setup(initial: Args) {
  let args = initial
  const move = vi.fn<(row: SavedThread) => Promise<boolean>>(async () => true)
  const closedRecords = { values: () => args.closed.values() }
  const hook = renderHook(() =>
    useAutoDoneClosedThreads({
      enabled: args.enabled,
      opened: args.opened,
      closedRecords,
      store: args.store,
      sentTabs: args.sentTabs,
      ready: args.ready,
      saving: args.saving,
      moveToDone: (row) => move(row)
    })
  )
  const update = (next: Partial<Args>) => {
    args = { ...args, ...next }
    hook.rerender()
  }
  return { ...hook, move, update }
}

const base = (overrides: Partial<Args> = {}): Args => ({
  enabled: true,
  opened: none,
  closed: [],
  store: closedStore,
  sentTabs: new Map(),
  ready: true,
  saving: new Set(),
  ...overrides
})

describe('useAutoDoneClosedThreads', () => {
  it('waits for the terminal tab to close instead of an agent status disappearing', async () => {
    const row = record()
    const { move, update } = setup(
      base({
        opened: open(row),
        store: terminalStore('tab-1')
      })
    )
    await act(async () => {})
    expect(move).not.toHaveBeenCalled()

    // Agent exits to its shell while the tab stays open.
    await act(async () => {
      update({ opened: none, closed: [row] })
    })
    expect(move).not.toHaveBeenCalled()

    // The tab itself closes.
    await act(async () => {
      update({ store: closedStore })
    })
    await act(async () => {})
    expect(move).toHaveBeenCalledTimes(1)
    expect(move).toHaveBeenCalledWith(row)
  })

  it('keeps an absolute retry deadline across unrelated updates', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-30T12:00:00Z'))
    const row = record()
    const { move, update } = setup(
      base({
        opened: open(row),
        store: terminalStore('tab-1')
      })
    )
    await act(async () => {})
    move.mockResolvedValueOnce(false)
    await act(async () => {
      update({ opened: none, closed: [row], store: closedStore })
    })
    await act(async () => {})
    expect(move).toHaveBeenCalledTimes(1)

    // Unrelated updates every 500ms must not restart the two-second delay.
    for (let i = 0; i < 4; i += 1) {
      vi.advanceTimersByTime(500)
      await act(async () => {
        update({ opened: { visible: new Set([`other-${i}`]), records: new Map() } })
      })
    }
    await act(async () => {})
    expect(move).toHaveBeenCalledTimes(2)
  })

  it('stops retrying after three attempts and after the thread reopens', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-30T12:00:00Z'))
    const row = record()
    const { move, update } = setup(
      base({
        opened: open(row),
        store: terminalStore('tab-1')
      })
    )
    await act(async () => {})
    move.mockResolvedValue(false)
    await act(async () => {
      update({ opened: none, closed: [row], store: closedStore })
    })
    for (let i = 0; i < 4; i += 1) {
      await act(async () => {})
      await act(async () => {
        vi.advanceTimersByTime(2000)
      })
    }
    expect(move).toHaveBeenCalledTimes(3)

    // Reopening the thread before its next retry abandons the automatic move.
    const reopened = record({ key: 'k2', pane: 'tab-2:leaf' })
    const second = setup(
      base({
        opened: open(reopened),
        store: terminalStore('tab-2')
      })
    )
    await act(async () => {})
    second.move.mockResolvedValueOnce(false)
    await act(async () => {
      second.update({ opened: none, closed: [reopened], store: closedStore })
    })
    await act(async () => {})
    await act(async () => {
      second.update({ opened: open(reopened), closed: [] })
    })
    await act(async () => {
      vi.advanceTimersByTime(10_000)
    })
    expect(second.move).toHaveBeenCalledTimes(1)
  })

  it('retains the close while the record is saving', async () => {
    const row = record()
    const { move, update } = setup(
      base({
        opened: open(row),
        store: terminalStore('tab-1')
      })
    )
    await act(async () => {})
    await act(async () => {
      update({ opened: none, closed: [row], store: closedStore, saving: new Set([row.key]) })
    })
    await act(async () => {})
    expect(move).not.toHaveBeenCalled()

    await act(async () => {
      update({ saving: new Set() })
    })
    await act(async () => {})
    expect(move).toHaveBeenCalledTimes(1)
  })

  it('does not move threads when the setting is off or the tab was sent to another window', async () => {
    const row = record()
    const off = setup(
      base({
        enabled: false,
        opened: open(row),
        store: terminalStore('tab-1')
      })
    )
    await act(async () => {})
    await act(async () => {
      off.update({ opened: none, closed: [row], store: closedStore })
    })
    expect(off.move).not.toHaveBeenCalled()

    const sent = setup(
      base({
        opened: open(row),
        store: terminalStore('tab-1')
      })
    )
    await act(async () => {})
    await act(async () => {
      sent.update({
        opened: none,
        closed: [row],
        store: closedStore,
        sentTabs: new Map([['tab-1', 'w2']])
      })
    })
    await act(async () => {})
    expect(sent.move).not.toHaveBeenCalled()
  })

  it('moves a chat thread when its structured chat tab closes', async () => {
    const row = record({ key: 'c1', chat: 'session-1', pane: 'chat-pane' })
    const chatStore: AutoDoneTabsStore = {
      tabsByWorktree: {},
      activityTabs: { w: [{ contentType: 'agent-session', entityId: 'session-1' }] },
      structuredTabs: [{ entityId: 'session-1', worktreeId: 'w' }]
    }
    const { move, update } = setup(
      base({
        opened: open(row),
        store: chatStore
      })
    )
    await act(async () => {})
    await act(async () => {
      update({ opened: none, closed: [row], store: closedStore })
    })
    await act(async () => {})
    expect(move).toHaveBeenCalledTimes(1)
  })
})
