import { expect, it } from 'vitest'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { terminalThreadTitle, threadRowTitle } from './sidebar-threads'
import type { SidebarThread } from './thread-record'

it('hides a legacy placeholder title on a saved row', () => {
  const thread = {
    paneTitle: 'New thread',
    repo: null,
    worktree: { displayName: 'workspace', branch: 'main' }
  } as unknown as SidebarThread
  expect(threadRowTitle(thread, { untitled: 'New thread' })).toBe('workspace')
  expect(
    threadRowTitle(
      { ...thread, paneTitle: 'NEW THREAD', untitledChat: false },
      { untitled: 'New thread' }
    )
  ).toBe('NEW THREAD')
})

it('matches AI-vault titles to the same provider session', () => {
  const tab = {
    id: 'tab',
    title: 'terminal',
    defaultTitle: 'terminal',
    aiVaultTitle: { agent: 'claude', sessionId: 'other', title: 'Named', kind: 'named' }
  } as unknown as TerminalTab
  expect(terminalThreadTitle(tab, 'claude', 'session', true)).toBe('')
  expect(terminalThreadTitle(tab, 'claude', 'other', true)).toBe('Named')
})
