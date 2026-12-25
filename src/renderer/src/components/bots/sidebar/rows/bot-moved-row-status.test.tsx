// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../../../../shared/agent-session/agent-session-wire'

const mocks = vi.hoisted(() => {
  const state: { emit: ((event: AgentSessionStatusEvent) => void) | null } = { emit: null }
  return state
})
// The host's status stream, as the wire delivers it.
vi.mock(
  '@/runtime/native-chat/requests/structured-agent-session-subscriptions',
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    subscribeStructuredAgentSessionStatus: async (
      _target: unknown,
      onEvent: (event: AgentSessionStatusEvent) => void
    ) => {
      mocks.emit = onEvent
      return { unsubscribe: () => {} }
    }
  })
)

import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { resetStructuredAgentSessionStatusFeedsForTests } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { BotGroup } from '../../../../../../shared/bots/bot-group'
import {
  workspaceIdentityOf,
  type BotWindowClaim
} from '../../../../../../shared/window-ownership/window-claims'
import { BotGroupRow } from '../../BotGroupRow'
import { useFolderAttention } from '../../folders/bot-folder-attention'

const SESSION = 'bot-group-member-ada'
const group: BotGroup = {
  id: 'crew',
  name: 'Launch Crew',
  hostId: 'local',
  folderWorkspaceId: 'fw-crew',
  members: [{ botId: 'ada', sessionId: SESSION }],
  revision: 1,
  folder: 'crew',
  replyMode: { kind: 'all' },
  createdAt: 1
}
const home = makeFolderWorkspace({ id: 'fw-crew', folderPath: '/groups/crew' })
const entry = { id: 'local/crew', kind: 'group' as const, group, home }
const NOW = 1_800_000_000_000
const NO_ASKS: ReadonlySet<string> = new Set()

function FolderCount(): React.JSX.Element {
  return <output>{useFolderAttention([entry], NO_ASKS).count}</output>
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  resetStructuredAgentSessionStatusFeedsForTests()
})

it('a group chat open in another window, and the folder that holds it, say it needs you', async () => {
  vi.setSystemTime(NOW)
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
  setWindowOwnershipSnapshot(
    {
      claims: [],
      ownerByWorkspace: {
        [workspaceIdentityOf('local', 'folder:fw-crew')]: 'win-2'
      }
    },
    { hydrated: true }
  )
  render(
    <ConfirmationDialogProvider>
      <TooltipProvider>
        <BotGroupRow
          group={group}
          home={home}
          members={[]}
          isActive={false}
          onOpen={() => {}}
          onManageMembers={() => {}}
          onDelete={() => {}}
        />
        <FolderCount />
      </TooltipProvider>
    </ConfirmationDialogProvider>
  )
  await vi.waitFor(() => expect(mocks.emit).not.toBeNull())
  const asking: AgentSessionStatusSummary = {
    sessionId: SESSION,
    workspaceId: 'folder:fw-crew',
    agent: 'claude',
    status: 'attention',
    latestPrompt: 'Ship it?',
    updatedAt: NOW
  }
  act(() => mocks.emit!({ type: 'snapshot', sessions: [asking] }))
  expect(screen.getByText('Needs permission')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toBe('1')
})

it.each([
  ['main', []],
  ['another window', ['Show Window', 'Move to Main Window']]
])(
  'an offline host’s group chat in %s cannot open in a new window, only come back',
  (place, expected) => {
    const hostId = 'runtime:away' as const
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog lists a paired server's groups under that server's host id, which the stored type has no room for.
    const away = { ...group, hostId } as unknown as BotGroup
    const claim: BotWindowClaim = {
      kind: 'bot',
      hostId,
      homeWorkspaceKey: 'folder:fw-crew',
      botId: 'crew'
    }
    const moved = place !== 'main'
    vi.stubGlobal('api', {
      ownership: { windowKey: 'main', windowKind: 'main' },
      runtime: { call: () => new Promise(() => {}) }
    })
    setBotHostListing({ hosts: [{ hostId, state: 'offline' }], updateNeeded: [] })
    setWindowOwnershipSnapshot(
      {
        claims: moved ? [{ windowKey: 'win-2', claims: [claim] }] : [],
        ownerByWorkspace: moved ? { [workspaceIdentityOf(hostId, 'folder:fw-crew')]: 'win-2' } : {}
      },
      { hydrated: true }
    )
    render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotGroupRow
            group={away}
            home={home}
            members={[]}
            isActive={false}
            onOpen={() => {}}
            onManageMembers={() => {}}
            onDelete={() => {}}
          />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
    fireEvent.contextMenu(screen.getByText('Launch Crew'))
    const enabled = screen
      .getAllByRole('menuitem')
      .filter((item) => item.getAttribute('aria-disabled') !== 'true')
      .map((item) => item.textContent ?? '')
    expect(enabled.filter((item) => item.includes('Window'))).toEqual(expected)
  }
)
