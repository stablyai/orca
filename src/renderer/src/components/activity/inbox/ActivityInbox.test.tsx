// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import ActivityInbox from './ActivityInbox'

// The panes as Activity sees them: read state, live state and which pane has focus. Opening a row marks it read
// and focuses its pane the way the real actions do, so the inbox is driven only through what it observes.
let threads: AgentPaneThread[] = []
const listeners = new Set<() => void>()
const readThreads = (): AgentPaneThread[] => threads
const subscribeThreads = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function setThreads(next: AgentPaneThread[]): void {
  threads = next
  for (const listener of listeners) {
    listener()
  }
}
function patchThread(paneKey: string, patch: Partial<AgentPaneThread>): void {
  setThreads(threads.map((t) => (t.paneKey === paneKey ? { ...t, ...patch } : t)))
}
/** Moves focus as a workspace switch, tab click or keyboard shortcut would; null is a pane with no agent. */
function focusPane(paneKey: string | null): void {
  act(() => {
    useAppStore.setState({ activeTabId: paneKey })
  })
}
// Whether opening a row moves focus there now; false models an open that is still activating.
let openMovesFocus = true

vi.mock('../threads/use-agent-pane-threads', () => ({
  useAllAgentPaneThreads: () => ({
    storeData: { acknowledgeAgents: () => {}, unacknowledgeAgents: () => {} },
    allThreads: useSyncExternalStore(subscribeThreads, readThreads)
  })
}))

vi.mock('../thread-list/use-activity-thread-action-bindings', () => ({
  useActivityThreadActionBindings: () => ({
    markThreadRead: (thread: AgentPaneThread) => patchThread(thread.paneKey, { unread: false }),
    selectThread: (thread: AgentPaneThread) => {
      if (openMovesFocus) {
        useAppStore.setState({ activeTabId: thread.paneKey })
      }
    },
    markAllThreadsRead: () => {},
    hasUnreadThreads: false
  })
}))

vi.mock('./ActivityInboxBotRows', async (importOriginal) => {
  const sources = { bots: [], requests: [] }
  return {
    ...(await importOriginal<typeof import('./ActivityInboxBotRows')>()),
    useActivityInboxBotSources: () => sources
  }
})

// The focused agent pane is the active tab id here; the real lookup's layout walk is not under test.
vi.mock('@/components/sidebar/workspace-card/activity/focused-agent-row-highlight', () => ({
  getFocusedAgentPaneKeyForWorktree: (state: { activeTabId: string | null }) => state.activeTabId
}))

const worktree = makeWorktree({ id: 'wt', repoId: 'repo' })

function entry(paneKey: string, state: AgentStatusEntry['state']): AgentStatusEntry {
  return {
    state,
    prompt: '',
    updatedAt: 10,
    stateStartedAt: 10,
    agentType: 'claude',
    paneKey,
    terminalTitle: 'claude',
    stateHistory: []
  }
}

function thread(
  paneKey: string,
  title: string,
  state: 'done' | 'waiting',
  overrides: Partial<AgentPaneThread> = {}
): AgentPaneThread {
  const paneEntry = entry(paneKey, state)
  return {
    paneKey,
    paneTitle: title,
    worktree,
    repo: null,
    tab: makeTab({ id: paneKey, worktreeId: worktree.id, title }),
    agentType: 'claude',
    currentAgentState: state === 'waiting' ? 'waiting' : null,
    currentAgentEntry: state === 'waiting' ? paneEntry : null,
    paneEntry,
    responsePreview: '',
    latestTimestamp: 10,
    latestEvent: null,
    events: [],
    unread: true,
    ...overrides
  }
}

const row = (title: string): HTMLElement | null => screen.queryByRole('button', { name: new RegExp(title) })
const open = (title: string): void => {
  act(() => {
    fireEvent.click(row(title)!)
  })
}

beforeEach(() => {
  openMovesFocus = true
  setThreads([])
  useAppStore.setState({ activeView: 'terminal', activeWorktreeId: 'wt', activeTabId: 'elsewhere' })
})

afterEach(cleanup)

it('lets a reviewed Done row go once you switch away from its agent, and keeps it gone on return', () => {
  setThreads([thread('done-pane', 'Finished task', 'done')])
  render(<ActivityInbox />)

  open('Finished task')
  // Still on it: kept, read, so the list doesn't jump under the pointer.
  expect(row('Finished task')).not.toBeNull()

  focusPane('other-pane')
  expect(row('Finished task')).toBeNull()

  focusPane('done-pane')
  expect(row('Finished task')).toBeNull()
})

it('lets a reviewed Done row go when you switch to a workspace with no agent focused', () => {
  setThreads([thread('done-pane', 'Finished task', 'done')])
  render(<ActivityInbox />)

  open('Finished task')
  focusPane(null)
  expect(row('Finished task')).toBeNull()
})

it('lets an earlier reviewed Done row go when you open the next one', () => {
  setThreads([
    thread('first-pane', 'First task', 'done'),
    thread('second-pane', 'Second task', 'done', { latestTimestamp: 5 })
  ])
  render(<ActivityInbox />)

  open('First task')
  open('Second task')
  expect(row('First task')).toBeNull()
  expect(row('Second task')).not.toBeNull()
})

it('keeps an opened row while its open is still landing, so it never vanishes on click', () => {
  openMovesFocus = false
  setThreads([thread('done-pane', 'Finished task', 'done')])
  render(<ActivityInbox />)

  open('Finished task')
  focusPane('another-pane')
  expect(row('Finished task')).not.toBeNull()
})

it('keeps unread news and an agent still waiting on you, whatever has focus', () => {
  setThreads([
    thread('unread-pane', 'Unread task', 'done'),
    thread('waiting-pane', 'Waiting task', 'waiting', { latestTimestamp: 5 })
  ])
  render(<ActivityInbox />)

  open('Waiting task')
  focusPane('other-pane')
  // Opening a to-do reads it, but it waits on you until answered.
  expect(row('Waiting task')).not.toBeNull()
  expect(row('Unread task')).not.toBeNull()
})

it('lists a reviewed agent again when a new turn finishes after you left it', () => {
  setThreads([thread('done-pane', 'Finished task', 'done')])
  render(<ActivityInbox />)

  open('Finished task')
  focusPane('other-pane')
  expect(row('Finished task')).toBeNull()

  act(() => patchThread('done-pane', { unread: true, latestTimestamp: 20 }))
  expect(row('Finished task')).not.toBeNull()
})
