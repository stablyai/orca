// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  clearWorktreeAgentExpansionStateForTests,
  seedWorktreeAgentExpansionStateForTests
} from '../activity/worktree-card-agents-expansion-state'
import WorktreeCard from './WorktreeCard'
import { toast } from 'sonner'
import type * as NativeChatCliForkRun from '@/components/tab-bar/session-actions/native-chat-cli-fork-run'
import type * as TabSessionHistorySwitch from '@/components/tab-bar/session-actions/tab-session-history-switch'

const forkRun = vi.hoisted(() => ({
  loaded: false,
  run: vi.fn<(args: { onComplete?: () => void }) => Promise<void>>(),
  /** When set, the fork subject resolves as one that cannot fork here. */
  unforkableSubject: false
}))

// Records when the run path is first imported, so a test can prove opening the menu does not load it.
vi.mock('@/components/tab-bar/session-actions/native-chat-cli-fork-run', async (importOriginal) => {
  forkRun.loaded = true
  return {
    ...(await importOriginal<typeof NativeChatCliForkRun>()),
    runNativeChatCliFork: forkRun.run
  }
})

vi.mock(
  '@/components/tab-bar/session-actions/tab-session-history-switch',
  async (importOriginal) => {
    const actual = await importOriginal<typeof TabSessionHistorySwitch>()
    return {
      ...actual,
      resolveTabSessionHistorySubject: (
        ...args: Parameters<typeof actual.resolveTabSessionHistorySubject>
      ) => (forkRun.unforkableSubject ? null : actual.resolveTabSessionHistorySubject(...args))
    }
  }
)

const declineConfirmation = async (): Promise<boolean> => false

// The card menu popup is lazy; load its chunk up front so findByRole waits on React, not the transform.
beforeAll(async () => {
  await import('../../workspace-actions/context-menu/WorktreeContextMenuPopup')
})

afterEach(() => {
  forkRun.run.mockReset()
  forkRun.unforkableSubject = false
  vi.restoreAllMocks()
  cleanup()
  clearWorktreeAgentExpansionStateForTests()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function renderAgentCard(mode: 'compact' | 'full', options: { hostId?: 'local' } = {}) {
  const worktree = makeWorktree({
    id: `${TEST_REPO.id}::/sample`,
    repoId: TEST_REPO.id,
    ...(options.hostId ? { hostId: options.hostId } : {})
  })
  const tab: Tab = {
    id: 'agent-tab',
    entityId: '11111111-1111-4111-8111-111111111111',
    contentType: 'agent-session',
    agentSessionAgent: 'codex',
    worktreeId: worktree.id,
    groupId: 'group',
    executionHostId: 'local',
    label: 'Chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
  const paneKey = chatPaneKey(tab.entityId)
  seedWorktreeAgentExpansionStateForTests(worktree.id, {
    expandedLineageParents: new Set(),
    expandedIdleChildGroups: new Set(),
    compactRootListExpanded: true
  })
  useAppStore.setState({
    repos: [TEST_REPO],
    worktreesByRepo: { [TEST_REPO.id]: [worktree] },
    agentActivityDisplayMode: mode,
    unifiedTabsByWorktree: { [worktree.id]: [tab] },
    agentStatusByPaneKey: acceptedAgentStatuses([
      [
        paneKey,
        {
          paneKey,
          worktreeId: worktree.id,
          agentType: 'codex',
          state: 'working',
          prompt: 'Draft a checklist',
          updatedAt: 1,
          stateStartedAt: 1,
          stateHistory: []
        }
      ]
    ])
  })
  const { container } = render(
    <ConfirmationDialogContext.Provider value={declineConfirmation}>
      <TooltipProvider>
        <WorktreeCard worktree={worktree} repo={TEST_REPO} isActive nativeDragEnabled={false} />
      </TooltipProvider>
    </ConfirmationDialogContext.Provider>
  )
  return { container, worktree, tab }
}

async function openEligibleChatMenu() {
  const rendered = renderAgentCard('compact', { hostId: 'local' })
  const row = rendered.container.querySelector<HTMLElement>(
    '.agent-disclosure-row[data-agent-row-menu]'
  )!
  row.focus()
  // A keyboard open leaves no pointer-open click suppression, so Enter reaches the item.
  fireEvent.keyDown(row, { key: 'F10', shiftKey: true })
  const rowMenu = within(await screen.findByRole('menu'))
  return { ...rendered, rowMenu }
}

it('renders Continue in terminal with the menu itself, before its run path loads', async () => {
  const { rowMenu } = await openEligibleChatMenu()
  // Same commit as the menu: no Suspense gap, nothing below it shifts later.
  const items = rowMenu.getAllByRole('menuitem').map((item) => item.textContent?.trim())
  expect(items.slice(0, 3)).toEqual(['Open', 'Continue in terminal', 'Copy ID'])
  expect(forkRun.loaded).toBe(false)
})

it('runs the fork once when Continue in terminal is selected for an eligible local chat', async () => {
  forkRun.run.mockImplementation(async ({ onComplete }) => onComplete?.())
  const { rowMenu, worktree, tab } = await openEligibleChatMenu()
  const fork = rowMenu.getByRole('menuitem', { name: 'Continue in terminal' })
  fork.focus()
  fireEvent.keyDown(fork, { key: 'Enter' })
  await waitFor(() => expect(forkRun.run).toHaveBeenCalledTimes(1))
  expect(forkRun.loaded).toBe(true)
  expect(forkRun.run.mock.calls[0]![0]).toMatchObject({
    subject: { kind: 'chat', sessionId: tab.entityId },
    tab: { id: tab.id, worktreeId: worktree.id },
    agent: 'codex'
  })
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
})

it('closes the menu and reports the agent gone when the run path refuses', async () => {
  const info = vi.spyOn(toast, 'info')
  forkRun.run.mockImplementation(async () => undefined)
  const { rowMenu } = await openEligibleChatMenu()
  const fork = rowMenu.getByRole('menuitem', { name: 'Continue in terminal' })
  fork.focus()
  fireEvent.keyDown(fork, { key: 'Enter' })
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  expect(forkRun.run).toHaveBeenCalledTimes(1)
  expect(info).toHaveBeenCalledWith('This agent is no longer open.')
  expect(info).not.toHaveBeenCalledWith("Can't continue this chat in terminal.")
})

it('closes the menu and says the chat cannot continue in terminal when its subject cannot fork', async () => {
  const info = vi.spyOn(toast, 'info')
  forkRun.unforkableSubject = true
  const { rowMenu } = await openEligibleChatMenu()
  const fork = rowMenu.getByRole('menuitem', { name: 'Continue in terminal' })
  fork.focus()
  fireEvent.keyDown(fork, { key: 'Enter' })
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  expect(forkRun.run).not.toHaveBeenCalled()
  expect(info).toHaveBeenCalledWith("Can't continue this chat in terminal.")
  expect(info).not.toHaveBeenCalledWith('This agent is no longer open.')
})

it.each(['compact', 'full'] as const)(
  'focuses the first item of the lazily loaded menu opened by keyboard from a %s agent row, then restores the row on Escape',
  async (mode) => {
    const { container } = renderAgentCard(mode)
    const row = container.querySelector<HTMLElement>('.agent-disclosure-row[data-agent-row-menu]')
    expect(row).not.toBeNull()
    row!.focus()
    // The popup has never mounted, so its menu root cannot see this keydown.
    fireEvent.keyDown(row!, { key: 'F10', shiftKey: true })
    const menu = await screen.findByRole('menu')
    const firstItem = within(menu).getAllByRole('menuitem')[0]
    expect(firstItem.textContent).toContain('Open')
    await waitFor(() => expect(document.activeElement).toBe(firstItem))
    expect(row!.hasAttribute('data-agent-row-menu-open')).toBe(true)

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(row))
    expect(row!.hasAttribute('data-agent-row-menu-open')).toBe(false)
  }
)

it.each(['compact', 'full'] as const)(
  'keeps Delete and its shortcut on the card header after opening the agent menu from a %s agent row',
  async (mode) => {
    const { container } = renderAgentCard(mode)
    const agentRowChild = container.querySelector('.agent-disclosure-row span')
    expect(agentRowChild).not.toBeNull()
    fireEvent.contextMenu(agentRowChild!)
    const rowMenu = within(await screen.findByRole('menu'))
    expect(rowMenu.getByRole('menuitem', { name: 'Open' })).not.toBeNull()
    expect(rowMenu.getByRole('menuitem', { name: /^Workspace/ })).not.toBeNull()
    expect(
      rowMenu.queryByRole('menuitem', { name: /^(Delet|Remove (Workspace|Project))/ })
    ).toBeNull()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })

    const title = container.querySelector('[data-worktree-title-inline-rename]')
    expect(title).not.toBeNull()
    fireEvent.contextMenu(title!)
    const headerMenu = within(await screen.findByRole('menu'))
    const deleteItem = headerMenu.getByRole('menuitem', { name: /^Delete/ })
    expect(deleteItem.querySelector('[data-slot="dropdown-menu-shortcut"]')?.textContent).toMatch(
      /^(⌘⇧⌫|Ctrl\+⇧\+Backspace)$/
    )
  }
)

it.each(['compact', 'full'] as const)(
  'prevents the %s agent row mousedown default only while it is a send target',
  (mode) => {
    const { container, worktree } = renderAgentCard(mode)
    const row = container.querySelector('[data-workspace-agent-row]')
    expect(row).not.toBeNull()
    expect(fireEvent.mouseDown(row!)).toBe(true)

    act(() =>
      useAppStore.getState().openAgentSendPopoverTargetMode({
        id: 'notes',
        worktreeId: worktree.id,
        source: 'diff-notes',
        prompt: 'Review notes',
        label: 'Notes',
        launchSource: 'notes_send'
      })
    )
    expect(row!.hasAttribute('data-agent-send-target')).toBe(true)
    expect(fireEvent.mouseDown(row!)).toBe(false)
  }
)
