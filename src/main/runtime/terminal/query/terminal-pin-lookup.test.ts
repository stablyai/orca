import { expect, it } from 'vitest'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { isTerminalTabPinnedInSession } from '../../session-tabs/terminal-retirement/paired-host-terminal-close'
import { inMemoryLayoutSession } from '../../../orcad/browser-providers/electron/in-memory-layout-session.test-fixture'
import { terminalPinLookupIdentity } from './terminal-pin-lookup'

const terminalTab = (worktreeId: string, isPinned: boolean): TerminalTab => ({
  id: 'saved-tab',
  ptyId: null,
  worktreeId,
  title: 'terminal',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 0,
  isPinned
})

it('looks up orphan and teammate PTY pins by saved identity and keeps unpinned state false', () => {
  const orphan = terminalPinLookupIdentity(
    { worktreeId: 'repo:/home', tabId: 'pty:pty-1' },
    'repo:/home',
    'saved-tab'
  )
  const teammate = terminalPinLookupIdentity(
    { worktreeId: 'repo:/home', tabId: 'saved-tab' },
    'person:worker:repo:/home',
    'saved-tab'
  )
  expect(teammate.worktreeId).toBe('person:worker:repo:/home')
  const layout = inMemoryLayoutSession()
  layout.write({
    ...layout.read(),
    tabsByWorktree: {
      'repo:/home': [terminalTab('repo:/home', true)],
      'person:worker:repo:/home': [terminalTab('person:worker:repo:/home', true)]
    }
  })
  const session = layout.read()

  expect(isTerminalTabPinnedInSession(session, orphan)).toBe(true)
  expect(isTerminalTabPinnedInSession(session, teammate)).toBe(true)
  const teammateOnlySession = {
    ...session,
    tabsByWorktree: {
      'repo:/home': [terminalTab('repo:/home', false)],
      'person:worker:repo:/home': [terminalTab('person:worker:repo:/home', true)]
    }
  }
  expect(isTerminalTabPinnedInSession(teammateOnlySession, teammate)).toBe(true)
  expect(
    isTerminalTabPinnedInSession(teammateOnlySession, {
      worktreeId: 'repo:/home',
      tabId: teammate.tabId
    })
  ).toBe(false)
  expect(terminalPinLookupIdentity({ worktreeId: 'repo:/home', tabId: 'saved-tab' })).toEqual({
    worktreeId: 'repo:/home',
    tabId: 'saved-tab'
  })
  expect(
    isTerminalTabPinnedInSession(
      {
        ...session,
        tabsByWorktree: { 'repo:/home': [terminalTab('repo:/home', false)] }
      },
      { worktreeId: 'repo:/home', tabId: 'saved-tab' }
    )
  ).toBe(false)
})
