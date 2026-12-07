// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  batchTerminalSessionNameWrites,
  getSavedTerminalSessionName,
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

function writeFromOtherWindow(sessionId: string, title: string, savedAt: number): void {
  const stored = JSON.parse(localStorage.getItem(TERMINAL_SESSION_NAMES_STORAGE_KEY) ?? '{}')
  stored[terminalSessionNameKey('local', sessionId)] = {
    title,
    agent: 'claude',
    tabId: 'tab-other-window',
    savedAt
  }
  localStorage.setItem(TERMINAL_SESSION_NAMES_STORAGE_KEY, JSON.stringify(stored))
}

afterEach(() => {
  vi.useRealTimers()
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
})
