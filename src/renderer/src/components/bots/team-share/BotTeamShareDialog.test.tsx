// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { Bot, BotMember } from '../../../../../shared/bot-types'
import { BotSharesSchema } from '../../../../../shared/bots/bot-team-shares'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SharedBotInviteDialog } from '../sharing/SharedBotInviteDialog'
import { addBotTeamShare, removeBotTeamShare, resendBotTeamShare } from './bot-team-share-rpc'
import { BotTeamShareDialogHost } from './BotTeamShareDialogHost'
import { useRemoveTeammateAccess } from './use-remove-teammate-access'

vi.mock('./bot-team-share-rpc', () => ({
  addBotTeamShare: vi.fn(async () => ({})),
  removeBotTeamShare: vi.fn(async () => ({})),
  resendBotTeamShare: vi.fn(async () => ({ emailed: true }))
}))
vi.mock('@/lib/bot-host-orca-account', () => ({
  useBotHostOrcaAccount: () => ({ state: 'signed-in', email: 'jo@acme.co', displayName: 'Jo' }),
  useBotHostOnOwnAccount: () => true
}))
// A Slack workspace with a member and a search that finds people: none of it may reach the dialog.
vi.mock('../connectors/bot-connector-entries', () => ({
  useBotConnectorEntries: () => [
    { kind: 'slack', key: 'slack:T1', teamId: 'T1', title: { service: 'Slack', name: 'Acme' } }
  ]
}))
vi.mock('../slack/use-slack-who-can-ask', () => ({
  useSlackWhoCanAsk: () => ({
    listed: (members: readonly BotMember[]) => members.filter((m) => m.source === 'slack'),
    stamp: { source: 'slack', workspaceId: 'T1' },
    max: 50,
    outsiders: { search: async () => ({ members: [{ id: 'U2', name: 'Sasha' }] }) },
    kind: 'slack',
    connector: 'Slack',
    workspace: 'Acme',
    accessRequests: null
  })
}))
vi.mock('../hosts/use-bot-host-label', () => ({ useBotHostLabel: () => 'Jo’s Mac' }))
vi.mock('../connectors/orca-cloud-signed-out', () => ({ useOrcaCloudSignedOut: () => false }))
vi.mock('../sharing/use-shared-bot-request-answer', () => ({
  useSharedBotRequestAnswer: () => ({ answering: false, answer: async () => {} })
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
  {
    kind: 'account',
    shareId: 's-bo',
    accountId: 'a2',
    email: 'bo@acme.co',
    name: 'Bo Park',
    addedAt: 1,
    acceptedAt: 2
  }
])
const slackMember = { id: 'U1', name: 'Sam Slack', source: 'slack', workspaceId: 'T1' }

function agent(): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dialog reads only these fields.
  return {
    id: 'ivy',
    name: 'Ivy',
    hostId: 'local',
    avatar: null,
    shares,
    members: [slackMember]
  } as unknown as Bot
}

function wrap(node: React.ReactNode): React.JSX.Element {
  return (
    <ConfirmationDialogProvider>
      <TooltipProvider>{node}</TooltipProvider>
    </ConfirmationDialogProvider>
  )
}

async function open(onClose = vi.fn()): Promise<typeof onClose> {
  await act(async () => {
    render(wrap(<BotTeamShareDialogHost bot={agent()} onClose={onClose} />))
  })
  return onClose
}

function field(): HTMLInputElement {
  return screen.getByRole('combobox')
}

async function pick(email: string): Promise<void> {
  await act(async () => {
    fireEvent.change(field(), { target: { value: email } })
  })
  await act(async () => {
    fireEvent.keyDown(field(), { key: 'Enter' })
  })
}

async function press(name: string | RegExp): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
  })
}

function setSettings(patch: Partial<GlobalSettings>): void {
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the bot settings are read.
    settings: { ...patch } as GlobalSettings,
    updateSettingsOrThrow: async (next: Partial<GlobalSettings>) => {
      useAppStore.setState((state) => ({ settings: { ...state.settings!, ...next } }))
    }
  })
}

beforeEach(() => setSettings({}))
afterEach(() => {
  cleanup()
  vi.mocked(addBotTeamShare).mockClear()
  vi.mocked(removeBotTeamShare).mockClear()
  vi.mocked(resendBotTeamShare).mockClear()
})

describe('the Share dialog', () => {
  it('adds Orca people only: no Slack or GitHub people, search or link marks', async () => {
    await open()
    expect(field().getAttribute('placeholder')).toBe('Email or Orca account')
    expect(screen.queryByText('Sam Slack')).toBeNull()
    expect(screen.queryByRole('img', { name: 'Slack' })).toBeNull()
    await act(async () => {
      fireEvent.change(field(), { target: { value: 'sa' } })
    })
    expect(screen.queryByText('Sasha')).toBeNull()
    expect(screen.queryByText(/Slack only/)).toBeNull()
  })

  it('turns into the Give access confirm in place, and Back keeps the picks', async () => {
    await open()
    await pick('priya@acme.co')
    await press('Share')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByText('Give priya@acme.co access to Ivy on your computer?')).toBeTruthy()
    expect(screen.getByText('They’ll have the same access you have on this computer.')).toBeTruthy()
    expect(screen.getByText('Read all of Ivy’s chats, yours too')).toBeTruthy()
    expect(screen.queryByRole('combobox')).toBeNull()
    await press('Back')
    expect(screen.getByRole('button', { name: 'Remove priya@acme.co' })).toBeTruthy()
    expect(addBotTeamShare).not.toHaveBeenCalled()
  })

  it('counts several picks in the title and names two, then the rest', async () => {
    await open()
    for (const email of ['a@x.co', 'b@x.co', 'c@x.co']) {
      await pick(email)
    }
    await press('Share')
    expect(screen.getByText('Give 3 people access to Ivy on your computer?')).toBeTruthy()
    expect(screen.getByText('a@x.co, b@x.co and 1 other')).toBeTruthy()
    await press('Back')
    await pick('d@x.co')
    await press('Share')
    expect(screen.getByText('a@x.co, b@x.co and 2 others')).toBeTruthy()
  })

  it('closes after Give access, without asking to discard', async () => {
    const onClose = await open()
    await pick('priya@acme.co')
    await press('Share')
    await press('Give access')
    expect(addBotTeamShare).toHaveBeenCalledWith(expect.objectContaining({ id: 'ivy' }), [
      'priya@acme.co'
    ])
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Discard invite?')).toBeNull()
  })

  it('stays on Give access, busy, until the share is saved, then closes from it', async () => {
    let settle!: () => void
    vi.mocked(addBotTeamShare).mockImplementationOnce(
      () => new Promise((resolve) => (settle = () => resolve({ bot: agent() })))
    )
    const onClose = await open()
    await pick('priya@acme.co')
    await press('Share')
    await press('Give access')
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.getByRole('button', { name: 'Give access' }).hasAttribute('disabled')).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => settle())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('asks Give access before Share again re-asks a declined person, then closes', async () => {
    const onClose = await open()
    await act(async () => {
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for Eli Ross' }), {
        button: 0,
        ctrlKey: false
      })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Share again' }))
    })
    expect(screen.getByText('Give Eli Ross access to Ivy on your computer?')).toBeTruthy()
    expect(resendBotTeamShare).not.toHaveBeenCalled()
    await press('Give access')
    expect(resendBotTeamShare).toHaveBeenCalledWith(expect.anything(), 's-eli')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('saves Don’t ask again only on Remove access, never on Back', async () => {
    await open()
    await press('Remove Alice Chen')
    await act(async () => {
      fireEvent.click(screen.getByRole('checkbox'))
    })
    await press('Back')
    expect(useAppStore.getState().settings?.skipRemoveAccessConfirm).toBeUndefined()
    await press('Remove Alice Chen')
    expect(screen.getByText('Remove Alice Chen’s access?')).toBeTruthy()
  })

  it('asks before × removes, in place, until Don’t ask again is ticked', async () => {
    await open()
    await press('Remove Alice Chen')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByText('Remove Alice Chen’s access?')).toBeTruthy()
    expect(removeBotTeamShare).not.toHaveBeenCalled()
    await act(async () => {
      fireEvent.click(screen.getByRole('checkbox'))
    })
    await press('Remove access')
    expect(removeBotTeamShare).toHaveBeenCalledWith(expect.anything(), 's-alice')
    expect(useAppStore.getState().settings?.skipRemoveAccessConfirm).toBe(true)
    // Skipped now: the next × removes at once.
    await press('Remove Bo Park')
    expect(screen.queryByText('Remove Bo Park’s access?')).toBeNull()
    expect(removeBotTeamShare).toHaveBeenLastCalledWith(expect.anything(), 's-bo')
  })
})

function PanelRemove(): React.JSX.Element {
  const removal = useRemoveTeammateAccess({ id: 'ivy', hostId: 'local', name: 'Ivy' })
  return (
    <button
      type="button"
      onClick={() => void removal.confirmAndRemove({ shareId: 's-alice', name: 'Alice Chen' })}
    >
      Remove access…
    </button>
  )
}

describe('Remove access outside the Share dialog', () => {
  it('asks with Don’t ask again, and honors the same setting', async () => {
    await act(async () => {
      render(wrap(<PanelRemove />))
    })
    await press('Remove access…')
    expect(screen.getByText('Remove Alice Chen’s access?')).toBeTruthy()
    expect(screen.getByText("Don't ask again")).toBeTruthy()
    await press('Cancel')
    expect(removeBotTeamShare).not.toHaveBeenCalled()

    setSettings({ skipRemoveAccessConfirm: true })
    await press('Remove access…')
    expect(screen.queryByText('Remove Alice Chen’s access?')).toBeNull()
    expect(removeBotTeamShare).toHaveBeenCalledWith(expect.anything(), 's-alice')
  })
})

describe('the invite card', () => {
  it('says what a teammate gets, and never that they see only their own chats', () => {
    render(
      <SharedBotInviteDialog
        request={{ shareId: 's1', botId: 'ivy', botName: 'Ivy', ownerName: 'Jinwoo Hong' }}
        open
        onOpenChange={() => {}}
      />
    )
    const facts = screen.getAllByRole('listitem').map((item) => item.textContent)
    expect(facts).toEqual([
      'You get your own chats, terminals and browser tabs on Jinwoo’s computer, using Jinwoo’s accounts.',
      'Everyone with access sees all of Ivy’s chats.',
      'It pauses while that computer is off.'
    ])
  })
})
