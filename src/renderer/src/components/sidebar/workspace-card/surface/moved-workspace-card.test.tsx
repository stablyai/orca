// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  workspaceIdentityOf,
  type WorkspaceWindowClaim
} from '../../../../../../shared/window-ownership/window-claims'
import WorktreeCard from './WorktreeCard'

const declineConfirmation = async (): Promise<boolean> => false

beforeAll(async () => {
  await import('../../workspace-actions/context-menu/WorktreeContextMenuPopup')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

it.each([
  ['classic', {}],
  ['v1', { experimentalNewWorktreeCardStyle: true }],
  ['v2', { experimentalNewWorktreeCardStyle: true, experimentalWorktreeCardV2: true }]
])(
  'a %s card open in another window says it needs you and only offers that window or main',
  async (_style, settings) => {
    const worktree = makeWorktree({ id: `${TEST_REPO.id}::/moved`, repoId: TEST_REPO.id })
    const claim: WorkspaceWindowClaim = {
      kind: 'workspace',
      hostId: 'local',
      workspaceKey: worktree.id
    }
    vi.stubGlobal('api', { ...window.api, runtime: { call: () => new Promise(() => {}) } })
    setWindowOwnershipSnapshot(
      {
        claims: [{ windowKey: 'win-2', claims: [claim] }],
        ownerByWorkspace: { [workspaceIdentityOf('local', worktree.id)]: 'win-2' }
      },
      { hydrated: true }
    )
    const now = 1_800_000_000_000
    vi.setSystemTime(now)
    useAppStore.setState({
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: [worktree] },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the card reads only its style from these.
      settings: settings as AppState['settings'],
      agentStatusByPaneKey: acceptedAgentStatuses([
        [
          'tab-1:1',
          {
            paneKey: 'tab-1:1',
            worktreeId: worktree.id,
            agentType: 'claude',
            state: 'waiting',
            prompt: 'Ship it?',
            updatedAt: now,
            stateStartedAt: now,
            stateHistory: []
          }
        ]
      ])
    })
    const { container } = render(
      <ConfirmationDialogContext.Provider value={declineConfirmation}>
        <TooltipProvider>
          <WorktreeCard
            worktree={worktree}
            repo={TEST_REPO}
            isActive={false}
            nativeDragEnabled={false}
            windowMarkerOwnerKey="win-2"
            windowMarkerLabel="Window 2"
          />
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )
    expect(screen.getByText('Needs you')).toBeTruthy()

    fireEvent.contextMenu(container.querySelector('[data-worktree-title-inline-rename]')!)
    const items = within(await screen.findByRole('menu')).getAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual(['Show Window', 'Move to Main Window'])
  }
)
