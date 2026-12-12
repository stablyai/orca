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

const declineConfirmation = async (): Promise<boolean> => false

vi.mock('@/components/tab-bar/session-actions/native-chat-cli-fork-run', async (original) => ({
  ...(await original<object>()),
  runNativeChatCliFork: async (args: { onComplete?: () => void }) => args.onComplete?.()
}))

// The popup loads lazily on first right-click; a cold import must not count against findByRole's 1 s wait.
beforeAll(async () => {
  await import('../../workspace-actions/context-menu/WorktreeContextMenuPopup')
})

afterEach(() => {
  cleanup()
  clearWorktreeAgentExpansionStateForTests()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function renderAgentCard(mode: 'compact' | 'full') {
  const worktree = makeWorktree({ id: `${TEST_REPO.id}::/sample`, repoId: TEST_REPO.id })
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
  return { container, worktree }
}

it.each(['compact', 'full'] as const)(
  'gives a %s agent row its own menu and keeps Delete with its shortcut on the card header',
  async (mode) => {
    const { container } = renderAgentCard(mode)
    const agentRowChild = container.querySelector('.agent-disclosure-row span')
    expect(agentRowChild).not.toBeNull()
    fireEvent.contextMenu(agentRowChild!)
    const rowMenu = within(await screen.findByRole('menu'))
    expect(
      rowMenu.queryByRole('menuitem', { name: /^(Delet|Remove (Workspace|Project))/ })
    ).toBeNull()
    expect(rowMenu.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(
      expect.arrayContaining(['Open', 'Workspace'])
    )
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })

    const title = container.querySelector('[data-worktree-title-inline-rename]')
    expect(title).not.toBeNull()
    fireEvent.contextMenu(title!)
    const headerMenu = within(await screen.findByRole('menu'))
    const deleteItem = headerMenu.getByRole('menuitem', { name: /^Delete/ })
    expect(deleteItem.querySelector('[data-slot="dropdown-menu-shortcut"]')?.textContent).toMatch(
      /^(⌘⇧⌫|Ctrl\+⇧\+Backspace)$/
    )
    expect(headerMenu.queryByRole('menuitem', { name: 'Open' })).toBeNull()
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

it('closes the row menu once Continue in terminal settles', async () => {
  const { container } = renderAgentCard('compact')
  fireEvent.contextMenu(container.querySelector('.agent-disclosure-row span')!)
  const menu = within(await screen.findByRole('menu'))
  const item = menu.getByRole('menuitem', { name: 'Continue in terminal' })
  // A primary press ends the opening right-click's click suppression, as a real pick does.
  fireEvent.pointerDown(item, { button: 0 })
  fireEvent.click(item)
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
})
