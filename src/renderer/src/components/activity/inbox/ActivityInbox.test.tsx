// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { subscribeAgentSubjectReads } from '@/attention/agent-subject-read-actions'
import { TooltipProvider } from '@/components/ui/tooltip'
import { registerActivityTerminalFocusReceiver } from '@/components/terminal-pane/input/focus/activity-terminal-focus-readiness'
import { registerActivitySurfaceReadiness } from '@/lib/workspace/activation/activity-surface-reveal'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makePersistedUI } from '@/store/slices/ui/ui-slice-test-harness'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import ActivityInbox from './ActivityInbox'

const FIXTURE_NOW = new Date('2026-01-01T12:00:00Z')
const FIRST_TURN_AT = FIXTURE_NOW.getTime() - 1000
const NEXT_TURN_AT = FIXTURE_NOW.getTime() + 1000
const workspace = makeWorktree({ id: 'activity-test-workspace', repoId: 'repo' })
const groupId = 'activity-test-group'
const first = makeTab({
  id: 'first-tab',
  worktreeId: workspace.id,
  customTitle: 'First task',
  createdAt: FIRST_TURN_AT
})
const second = makeTab({
  id: 'second-tab',
  worktreeId: workspace.id,
  customTitle: 'Second task',
  sortOrder: 1,
  createdAt: FIRST_TURN_AT
})
const firstPane = makePaneKey(first.id, '00000000-0000-4000-8000-000000000001')
const secondPane = makePaneKey(second.id, '00000000-0000-4000-8000-000000000002')
const tabs = [first, second]
const unifiedTabs: Tab[] = tabs.map((tab) => ({
  id: tab.id,
  entityId: tab.id,
  groupId,
  worktreeId: workspace.id,
  contentType: 'terminal',
  label: tab.title,
  customLabel: tab.customTitle,
  color: tab.color,
  sortOrder: tab.sortOrder,
  createdAt: tab.createdAt
}))

function agent(
  paneKey: string,
  state: AgentStatusEntry['state'],
  at = FIRST_TURN_AT
): [string, AgentStatusEntry] {
  return [
    paneKey,
    {
      paneKey,
      state,
      updatedAt: at,
      stateStartedAt: at,
      worktreeId: workspace.id,
      agentType: 'claude',
      prompt: '',
      stateHistory: []
    }
  ]
}

function seed(...entries: ReturnType<typeof agent>[]): void {
  useAppStore.setState({ agentStatusByPaneKey: acceptedAgentStatuses(entries) })
}

function renderInbox() {
  return render(
    <TooltipProvider>
      <aside data-sidebar-content-shell="">
        <button type="button">Activity header</button>
        <ActivityInbox />
        <div data-sidebar-workspace-footer="">
          <button type="button">Workspace footer</button>
        </div>
      </aside>
      <button type="button">Another surface</button>
    </TooltipProvider>
  )
}

const row = (title: string): HTMLElement | null =>
  screen.queryByRole('button', { name: new RegExp(title) })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(FIXTURE_NOW)
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: workspace.id,
    worktreesByRepo: { repo: [workspace] },
    tabsByWorktree: { [workspace.id]: tabs },
    unifiedTabsByWorktree: { [workspace.id]: unifiedTabs },
    groupsByWorktree: {
      [workspace.id]: [
        {
          id: groupId,
          worktreeId: workspace.id,
          activeTabId: first.id,
          tabOrder: [first.id, second.id]
        }
      ]
    },
    activeGroupIdByWorktree: { [workspace.id]: groupId },
    layoutByWorktree: { [workspace.id]: { type: 'leaf', groupId } }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('keeps the reviewed row until input leaves the Activity column, then respects hydrated read state', () => {
  seed(agent(firstPane, 'done'))
  const inbox = renderInbox()

  fireEvent.click(row('First task')!)
  const reviewed = useAppStore.getState().acknowledgedAgentsByPaneKey
  expect(reviewed[firstPane]).toBeGreaterThan(0)
  expect(row('First task')?.getAttribute('aria-current')).toBe('true')
  const activityHeader = screen.getByRole('button', { name: 'Activity header' })
  fireEvent.pointerDown(activityHeader)
  expect(row('First task')).not.toBeNull()
  fireEvent.keyDown(activityHeader, { key: 'Tab' })
  expect(row('First task')).not.toBeNull()
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Workspace footer' }))
  expect(row('First task')).toBeNull()

  inbox.unmount()
  vi.stubGlobal('api', { ui: { set: vi.fn().mockResolvedValue(undefined) } })
  useAppStore.setState({ acknowledgedAgentsByPaneKey: {} })
  useAppStore
    .getState()
    .hydratePersistedUI(makePersistedUI({ acknowledgedAgentsByPaneKey: reviewed }), 'startup')
  renderInbox()
  expect(row('First task')).toBeNull()
})

it('keeps a new unread turn and an unanswered agent after releasing a reviewed snapshot', () => {
  const waiting = agent(secondPane, 'blocked')
  seed(agent(firstPane, 'done'), waiting)
  renderInbox()

  fireEvent.click(row('First task')!)
  const stamp = useAppStore.getState().acknowledgedAgentsByPaneKey[firstPane]
  vi.setSystemTime(NEXT_TURN_AT)
  act(() => seed(agent(firstPane, 'done', NEXT_TURN_AT), waiting))
  fireEvent.keyDown(screen.getByRole('button', { name: 'Another surface' }), { key: 'a' })

  expect(row('First task')).not.toBeNull()
  expect(useAppStore.getState().acknowledgedAgentsByPaneKey[firstPane]).toBe(stamp)
  expect(row('Second task')).not.toBeNull()
})

it('gives a nested open from the read-acknowledgement boundary sole authority to activate', () => {
  seed(agent(firstPane, 'done'), agent(secondPane, 'done'))
  renderInbox()
  const openSecond = subscribeAgentSubjectReads((_reads, bySubject) => {
    if (bySubject.has(firstPane)) {
      fireEvent.click(row('Second task')!)
    }
  })
  try {
    fireEvent.click(row('First task')!)
    expect(useAppStore.getState().activeTabIdByWorktree[workspace.id]).toBe(second.id)
    expect(row('Second task')?.getAttribute('aria-current')).toBe('true')
    expect(row('First task')).toBeNull()
  } finally {
    openSecond()
  }
})

it.each(['stays selected', 'switches away and back', 'receives outside input'])(
  'honors delayed terminal focus only when the ready target stays selected without interruption (%s)',
  async (navigation) => {
    seed(agent(firstPane, 'done'))
    renderInbox()
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame))
    vi.stubGlobal('cancelAnimationFrame', () => {})
    const target = screen.getByRole('button', { name: 'Activity header' })
    const otherControl = screen.getByRole('button', { name: 'Another surface' })
    const removeReadiness = registerActivitySurfaceReadiness('main', first.id, workspace.id)
    const removeReceiver = registerActivityTerminalFocusReceiver(workspace.id, first.id, () =>
      target.focus()
    )
    try {
      fireEvent.click(row('First task')!)
      expect(frames.length).toBeGreaterThan(0)
      await Promise.resolve()
      if (navigation === 'switches away and back') {
        act(() => {
          const { setActiveTab } = useAppStore.getState()
          setActiveTab(second.id)
          expect(useAppStore.getState().activeTabIdByWorktree[workspace.id]).toBe(second.id)
          setActiveTab(first.id)
        })
      } else if (navigation === 'receives outside input') {
        fireEvent.pointerDown(otherControl)
        expect(row('First task')).toBeNull()
      }
      expect(useAppStore.getState().activeTabIdByWorktree[workspace.id]).toBe(first.id)
      otherControl.focus()
      act(() => {
        for (const frame of frames.splice(0)) {
          frame(0)
        }
      })
      expect(document.activeElement).toBe(navigation === 'stays selected' ? target : otherControl)
    } finally {
      removeReceiver()
      removeReadiness()
    }
  }
)
