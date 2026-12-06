// @vitest-environment happy-dom
import { formatShortTimeAgo } from '../../../../../shared/time-format/short-time-ago'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../../shared/bot-types'
import { BotSharesSchema } from '../../../../../shared/bots/bot-team-shares'
import { BotConnectorPageRow } from '../BotConnectorPageRow'
import { removeBotTeamShare } from '../team-share/bot-team-share-rpc'
import BotPeoplePanel from './BotPeoplePanel'
import { OWNER_VIEW_ACCOUNT } from '../../../../../shared/workspace/identity/person-workspace-key'

vi.mock('../BotConnectorPageRow', async (importOriginal) => {
  const actual: { BotConnectorPageRow: typeof BotConnectorPageRow } = await importOriginal()
  return { BotConnectorPageRow: vi.fn(actual.BotConnectorPageRow) }
})
vi.mock('../team-share/bot-team-share-rpc', () => ({
  addBotTeamShare: vi.fn(async () => ({})),
  removeBotTeamShare: vi.fn(async () => ({})),
  resendBotTeamShare: vi.fn(async () => ({ emailed: true }))
}))
vi.mock('@/lib/bot-host-orca-account', () => ({
  useBotHostOrcaAccount: () => ({ state: 'signed-in', email: 'jo@acme.co', displayName: 'Jo Kim' }),
  useBotHostOnOwnAccount: () => true
}))
vi.mock('../team-share/use-bot-panel-sharing', () => ({
  useBotPanelSharing: () => ({ sharing: null, setSharing: () => {}, sharingOffered: true })
}))
const tree = vi.hoisted(() => {
  const chats: { lastActiveAt: number; person?: unknown }[] = []
  return { chats }
})
vi.mock('../use-bot-chat-tree', () => ({ useBotOwnChatTree: () => tree }))
// The owner's list on Alice's copy has a tab she hasn't seen.
vi.mock('@/runtime/teammate-view/teammate-tab-changes', async () => {
  const keys = await import('../../../../../shared/workspace/identity/person-workspace-key')
  const owner = keys.personWorkspaceKey({
    folderWorkspaceId: 'f1',
    botId: 'ivy',
    accountId: keys.OWNER_VIEW_ACCOUNT
  })
  return { useTeammateTabChanges: () => ({ changedAt: new Map(), fresh: new Set([owner]) }) }
})
const viewTeammateWorkspace = vi.fn()
vi.mock('@/runtime/teammate-view/teammate-view-owner', () => ({
  useCanViewTeammates: () => true,
  useCanViewOwner: () => true,
  endTeammateView: () => {},
  viewTeammateWorkspace: (...args: unknown[]) => viewTeammateWorkspace(...args)
}))

const shares = BotSharesSchema.parse([
  {
    kind: 'account',
    shareId: 's-alice',
    accountId: 'a1',
    email: 'alice@acme.co',
    name: 'Alice Chen',
    addedAt: 1,
    acceptedAt: 2
  },
  {
    kind: 'account',
    shareId: 's-eli',
    accountId: 'a3',
    email: 'eli@acme.co',
    name: 'Eli Ross',
    addedAt: 1,
    declinedAt: 2
  },
  { kind: 'invite', shareId: 's-dana', email: 'dana@acme.co', addedAt: 1 }
])

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the panel reads only these fields.
const agent = {
  id: 'ivy',
  name: 'Ivy',
  hostId: 'local',
  folderWorkspaceId: 'f1',
  avatar: null,
  shares
} as unknown as Bot
// Their copy of the same agent: the people by name, as its host names them, and no share list.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the panel reads only these fields.
const mateCopy = {
  id: 'ivy',
  name: 'Ivy',
  hostId: 'runtime:shared-ivy',
  folderWorkspaceId: 'f1',
  avatar: null,
  shareViewer: {
    accountId: 'a1',
    ownerName: 'Jo Kim',
    teammates: [
      { accountId: 'a1', name: 'Alice Chen', joined: true },
      { accountId: 'a2', name: 'Bo Park', joined: true },
      { accountId: 'a4', name: 'Pat Lee' }
    ]
  }
} as unknown as Bot
let shown: Bot = agent
vi.mock('../bot-workspace', () => ({ useBotForWorkspace: () => shown }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  shown = agent
  tree.chats = []
})

async function mount(): Promise<void> {
  await act(async () => {
    render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotPeoplePanel />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
  })
}

describe('BotPeoplePanel', () => {
  it('draws each person on the connector row, owner first, then teammates, then who was asked', async () => {
    await mount()
    const rows = vi.mocked(BotConnectorPageRow).mock.calls.map(([props]) => ({
      name: props.name,
      description: props.description,
      status: props.status?.label ?? null,
      opens: typeof props.onOpen === 'function'
    }))
    expect(rows.slice(-4)).toEqual([
      { name: 'Jo Kim', description: 'You · owner', status: null, opens: true },
      { name: 'Alice Chen', description: 'alice@acme.co', status: null, opens: true },
      { name: 'Eli Ross', description: null, status: 'Declined', opens: false },
      { name: 'dana@acme.co', description: null, status: 'Invited', opens: false }
    ])
    expect(screen.getByRole('heading', { name: 'People' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Alice Chen' }))
    expect(viewTeammateWorkspace).toHaveBeenCalledWith(agent, 'a1', 'people-row')
  })

  it('right-click offers View tabs and Remove access, which asks before removing', async () => {
    await mount()
    await act(async () => {
      fireEvent.contextMenu(screen.getByRole('button', { name: 'Alice Chen' }))
    })
    const menu = screen.getByRole('menu')
    expect(within(menu).getByRole('menuitem', { name: 'View tabs' })).toBeTruthy()
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Remove access…' }))
    })
    expect(removeBotTeamShare).not.toHaveBeenCalled()
    expect(await screen.findByText('Remove Alice Chen’s access?')).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove access' }))
    })
    expect(removeBotTeamShare).toHaveBeenCalledWith(agent, 's-alice')
  })

  it('shows a teammate the same people by name, the owner too, each opening as the owner’s do, and no way to ask or remove anyone', async () => {
    shown = mateCopy
    await mount()
    const rows = vi.mocked(BotConnectorPageRow).mock.calls.map(([props]) => ({
      name: props.name,
      description: props.description,
      opens: typeof props.onOpen === 'function'
    }))
    // The owner's row marks his new tab as anyone's does.
    expect(
      vi
        .mocked(BotConnectorPageRow)
        .mock.calls.some(([props]) => props.name === 'Jo Kim' && props.emphasized === true)
    ).toBe(true)
    // Pat was asked but is not in yet: only the owner sees who was asked.
    expect(rows.slice(-3)).toEqual([
      { name: 'Alice Chen', description: 'You', opens: true },
      { name: 'Jo Kim', description: 'Owner', opens: true },
      { name: 'Bo Park', description: null, opens: true }
    ])
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Bo Park' }))
    expect(viewTeammateWorkspace).toHaveBeenCalledWith(mateCopy, 'a2', 'people-row')
    // The owner's own workspace opens the same way.
    fireEvent.click(screen.getByRole('button', { name: 'Jo Kim' }))
    expect(viewTeammateWorkspace).toHaveBeenCalledWith(mateCopy, OWNER_VIEW_ACCOUNT, 'people-row')
    await act(async () => {
      fireEvent.contextMenu(screen.getByRole('button', { name: 'Bo Park' }))
    })
    const menu = screen.getByRole('menu')
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent)
    ).toEqual(['View tabs'])
  })

  it('dates the owner’s row on a teammate’s window by his chats, as anyone’s by theirs', async () => {
    shown = mateCopy
    const NOW = 1_800_000_000_000
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    const hours = (n: number) => NOW - n * 3_600_000
    // The owner's chat (no person) three hours ago; Bo's five.
    tree.chats = [
      { lastActiveAt: hours(3) },
      { lastActiveAt: hours(5), person: { accountId: 'a2' } }
    ]
    try {
      await mount()
      expect(screen.getByText(formatShortTimeAgo(hours(3)))).toBeTruthy()
      expect(screen.getByText(formatShortTimeAgo(hours(5)))).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['dana@acme.co', 's-dana'],
    ['Eli Ross', 's-eli']
  ])('removes %s, who never got in, at once with no access-loss confirm', async (who, shareId) => {
    await mount()
    await act(async () => {
      fireEvent.contextMenu(screen.getByText(who))
    })
    await act(async () => {
      fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Remove' }))
    })
    expect(screen.queryByText(`Remove ${who}’s access?`)).toBeNull()
    expect(removeBotTeamShare).toHaveBeenCalledWith(agent, shareId)
  })
})
