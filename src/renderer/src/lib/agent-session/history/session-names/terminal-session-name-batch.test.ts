// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  batchTerminalSessionNameWrites,
  getSavedTerminalSessionName,
  getTerminalSessionNameEntry,
  saveTerminalSessionName,
  subscribeTerminalSessionNames,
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

  it('keeps names saved earlier in a batch visible after a first subscriber joins', () => {
    batchTerminalSessionNameWrites(() => {
      save('a', 'Name a')
      const unsubscribe = subscribeTerminalSessionNames(() => {})
      expect(getSavedTerminalSessionName('local', 'claude', 'a')).toBe('Name a')
      unsubscribe()
    })

    expect(getSavedTerminalSessionName('local', 'claude', 'a')).toBe('Name a')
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
