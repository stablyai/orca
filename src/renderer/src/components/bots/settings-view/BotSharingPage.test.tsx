// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../../shared/bot-types'
import { BotSharedFromSchema } from '../../../../../shared/bots/sharing/bot-shared-from'
import { BotSharesSchema } from '../../../../../shared/bots/bot-team-shares'
import { BotTeamShareDialogHost } from '../team-share/BotTeamShareDialogHost'
import type { LinkRead } from '../sharing/use-bot-share-link'
import { BotSharedFromLine } from './BotSharedFromLine'
import { BotSharingPage } from './BotSharingPage'

const { addBotTeamShare, removeBotTeamShare, resendBotTeamShare } = vi.hoisted(() => ({
  addBotTeamShare: vi.fn(async () => {}),
  removeBotTeamShare: vi.fn(async () => {}),
  resendBotTeamShare: vi.fn(async () => ({ emailed: true }))
}))
vi.mock('../team-share/bot-team-share-rpc', () => ({
  addBotTeamShare,
  removeBotTeamShare,
  resendBotTeamShare
}))
vi.mock('@/lib/bot-host-orca-account', () => ({
  useBotHostOrcaAccount: () => ({ state: 'signed-in', email: 'jo@acme.co', displayName: 'Jo' })
}))
vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', () => ({
  useTeamSharingOffered: () => true
}))
vi.mock('../connectors/bot-connector-entries', () => ({ useBotConnectorEntries: () => [] }))
vi.mock('../hosts/use-bot-host-label', () => ({ useBotHostLabel: () => null }))
vi.mock('../connectors/orca-cloud-signed-out', () => ({ useOrcaCloudSignedOut: () => false }))
const linkRead = vi.hoisted(() => {
  const read: { current: LinkRead } = { current: { kind: 'read', link: null } }
  return read
})
vi.mock('../sharing/use-bot-share-link', () => ({
  useBotShareLink: () => ({ read: linkRead.current, reread: () => {}, otherLinks: false })
}))
vi.mock('../sharing/BotShareFlow', () => ({ BotSharePreview: () => null }))

// Shares and copy origin as stored before this page existed: one accepted teammate and one invite.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the page reads only these fields.
const bot = {
  id: 'b1',
  name: 'Ada',
  hostId: 'local',
  members: [],
  shares: BotSharesSchema.parse([
    {
      kind: 'account',
      shareId: 's1',
      accountId: 'a1',
      name: 'Dara',
      email: 'dara@acme.co',
      addedAt: 1,
      acceptedAt: 2
    },
    { kind: 'invite', shareId: 's2', email: 'sam@acme.co', addedAt: 2 }
  ]),
  sharedFrom: BotSharedFromSchema.parse({
    shareId: 'l1',
    packageId: 'p1',
    versionId: 'v1',
    sharedBy: 'Dara',
    sharedAt: '2026-11-08T00:00:00Z'
  })
} as unknown as Bot

function Providers({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <ConfirmationDialogProvider>
      <TooltipProvider>{children}</TooltipProvider>
    </ConfirmationDialogProvider>
  )
}

afterEach(() => {
  linkRead.current = { kind: 'read', link: null }
  cleanup()
  removeBotTeamShare.mockClear()
  addBotTeamShare.mockClear()
  resendBotTeamShare.mockClear()
})

describe('Settings › Sharing and the Share dialog', () => {
  it('draw one people list: same rows, and a remove on either asks, then reaches the same share', async () => {
    const page = render(<BotSharingPage bot={bot} />, { wrapper: Providers })
    const pageRows = within(page.container)
      .getAllByRole('listitem')
      .map((row) => row.textContent)
    expect(pageRows).toEqual(['Jo (you)jo@acme.coOwner', 'Daradara@acme.co', 'sam@acme.coInvited'])
    // Teammates have it, so nothing on the page says the agent is not shared.
    expect(screen.queryByText('Not shared')).toBeNull()
    expect(screen.getByText('Create copy link')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Dara' }))
    // The confirmation renders once its lazy surface loads, outside act's batch.
    const removeAccess = await screen.findByRole('button', { name: 'Remove access' })
    await act(async () => {
      fireEvent.click(removeAccess)
    })
    cleanup()

    render(<BotTeamShareDialogHost bot={bot} onClose={() => {}} />, { wrapper: Providers })
    const dialog = screen.getByRole('dialog')
    expect(
      within(dialog)
        .getAllByRole('listitem')
        .map((row) => row.textContent)
    ).toEqual(pageRows)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove Dara' }))
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove access' }))
    })
    expect(removeBotTeamShare.mock.calls).toEqual([
      [bot, 's1'],
      [bot, 's1']
    ])
  })

  it('asks Give access before Add shares, with the Share dialog’s words', async () => {
    render(<BotSharingPage bot={bot} />, { wrapper: Providers })
    const field = screen.getByRole('combobox')
    fireEvent.focus(field)
    fireEvent.change(field, { target: { value: 'priya@acme.co' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    })
    expect(screen.getByText('Give priya@acme.co access to Ada on your computer?')).toBeTruthy()
    expect(screen.getByText('They’ll have the same access you have on this computer.')).toBeTruthy()
    expect(screen.getByText('Run commands and change any of your files')).toBeTruthy()
    expect(screen.getByText('Use your accounts, like GitHub and Google')).toBeTruthy()
    expect(screen.getByText('Read all of Ada’s chats, yours too')).toBeTruthy()
    expect(addBotTeamShare).not.toHaveBeenCalled()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Give access' }))
    })
    expect(addBotTeamShare).toHaveBeenCalledWith(bot, ['priya@acme.co'])
  })

  it('keeps a pick made while Add is still saving', async () => {
    let settle!: () => void
    addBotTeamShare.mockImplementationOnce(() => new Promise<void>((resolve) => (settle = resolve)))
    render(<BotSharingPage bot={bot} />, { wrapper: Providers })
    const field = screen.getByRole('combobox')
    const pick = (email: string) => {
      fireEvent.focus(field)
      fireEvent.change(field, { target: { value: email } })
      fireEvent.keyDown(field, { key: 'Enter' })
    }
    pick('priya@acme.co')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Give access' }))
    })
    pick('lee@acme.co')
    await act(async () => settle())
    expect(screen.queryByRole('button', { name: 'Remove priya@acme.co' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Remove lee@acme.co' })).toBeTruthy()
  })

  it('asks Give access before Share again re-asks a declined person', async () => {
    const declined = {
      ...bot,
      shares: BotSharesSchema.parse([
        {
          kind: 'account',
          shareId: 's3',
          accountId: 'a3',
          name: 'Eli Ross',
          email: 'eli@acme.co',
          addedAt: 1,
          declinedAt: 2
        }
      ])
    }
    render(<BotSharingPage bot={declined} />, { wrapper: Providers })
    await act(async () => {
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for Eli Ross' }), {
        button: 0,
        ctrlKey: false
      })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Share again' }))
    })
    expect(screen.getByText('Give Eli Ross access to Ada on your computer?')).toBeTruthy()
    expect(resendBotTeamShare).not.toHaveBeenCalled()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Give access' }))
    })
    expect(resendBotTeamShare).toHaveBeenCalledWith(declined, 's3')
  })

  it('names a copied agent by where it was copied from', () => {
    render(<BotSharedFromLine bot={bot} />)
    expect(screen.getByText('Copied from Dara')).toBeTruthy()
  })

  it('offers Create copy link when signed out, never a spinner', () => {
    linkRead.current = { kind: 'signIn' }
    render(<BotSharingPage bot={bot} />, { wrapper: Providers })
    expect(screen.getByText('Create copy link')).toBeTruthy()
    expect(screen.queryByText('Loading shared links…')).toBeNull()
  })
})
