// @vitest-environment happy-dom

import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import type { Bot } from '../../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { botPermissionNotes } from '../../../../../shared/bots/access/bot-access-reach'
import { useConfirmBotAccess, type BotAccessConfirm } from './bot-access-confirm'
import { BotWhoCanAskInsetList } from './BotWhoCanAskInsetList'
import { BotWhoCanAskList, type BotWhoCanAskService } from './BotWhoCanAskList'

let hostBots: Bot[] = []

vi.mock('@/lib/bot-catalog', () => ({
  updateBot: vi.fn().mockResolvedValue(undefined),
  useHostBots: () => hostBots
}))

vi.mock('./BotAccessReach', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    useBotAccessSignals: () => ({
      permission: { mode: 'ask' as const, fellBackFrom: null },
      google: [],
      googleUnknown: false
    })
  }
})

vi.mock('./use-bot-access-place', () => ({
  useBotAccessPlace: () => ({ computer: 'this computer', there: 'here', local: true })
}))

vi.mock('../hosts/use-bot-host-label', () => ({
  useBotHostLabel: () => null,
  useBotComputerLabel: () => 'this computer',
  selectBotComputerLabel: () => null
}))

vi.mock('@/lib/bot-host-orca-account', () => ({
  useBotHostOnOwnAccount: () => true
}))

const BOT: Bot = {
  id: 'bot-scout',
  name: 'Scout',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: 'scout',
  folderWorkspaceId: 'fw-scout',
  agent: 'claude',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

function ConfirmTrigger({ grant }: { grant: BotAccessConfirm }): React.JSX.Element {
  const confirm = useConfirmBotAccess()
  return (
    <button type="button" onClick={() => void confirm(grant)}>
      Open confirm
    </button>
  )
}

hostBots = [BOT]

afterEach(() => {
  hostBots = [BOT]
  cleanup()
})

describe('bot access confirm dialog (Variant C) and shared inset list', () => {
  async function openConfirm(grant: BotAccessConfirm) {
    render(
      <ConfirmationDialogProvider>
        <ConfirmTrigger grant={grant} />
      </ConfirmationDialogProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open confirm' }))
    return screen.findByRole('dialog')
  }

  it('renders group-only confirm with full group name, owner-only approval, and Variant C scope note', async () => {
    const dialog = await openConfirm({
      botName: 'Scout',
      details: { bot: BOT, connector: 'lark' },
      people: [{ id: 'oc_release', name: 'Release Ops', group: true }],
      connector: 'Feishu',
      workspace: 'Northstar Labs'
    })

    expect(dialog.textContent).toContain('Give Release Ops access to Scout?')
    expect(dialog.textContent).toContain('Feishu (Northstar Labs)')
    expect(dialog.textContent).toContain('They’ll act as you on this computer.')
    expect(dialog.textContent).toContain('Only you can approve its prompts')
    expect(dialog.textContent).toContain(
      'Everyone in Release Ops can ask by @mentioning Scout in that group, not in DMs.'
    )
    expect(dialog.querySelector('svg.lucide-users')).not.toBeNull()
  })

  it('renders person-only confirm unchanged with no scope divider or Users note', async () => {
    const dialog = await openConfirm({
      botName: 'Scout',
      details: { bot: BOT, connector: 'lark' },
      people: [{ id: 'ou_derek', name: 'Derek Lin' }],
      connector: 'Feishu',
      workspace: 'Northstar Labs'
    })

    expect(dialog.textContent).toContain('Give Derek access to Scout?')
    expect(dialog.textContent).toContain('Derek Lin')
    expect(dialog.textContent).toContain('Feishu (Northstar Labs)')
    expect(dialog.textContent).toContain('Derek can approve its prompts')
    expect(dialog.querySelector('svg.lucide-users')).toBeNull()
  })

  it('renders mixed person + group confirm accurately for both', async () => {
    const dialog = await openConfirm({
      botName: 'Scout',
      details: { bot: BOT, connector: 'lark' },
      people: [
        { id: 'ou_derek', name: 'Derek Lin' },
        { id: 'oc_release', name: 'Release Ops', group: true }
      ],
      connector: 'Feishu',
      workspace: 'Northstar Labs'
    })

    expect(dialog.textContent).toContain('Give access to Scout?')
    expect(dialog.textContent).toContain('Derek Lin, Release Ops')
    expect(dialog.textContent).toContain('Only you and Derek can approve its prompts')
    expect(dialog.textContent).toContain(
      'Everyone in Release Ops can ask by @mentioning Scout in that group, not in DMs.'
    )
  })

  it('accounts for existing individually invited approvers on the same connector workspace', async () => {
    const botWithDerek: Bot = {
      ...BOT,
      members: [
        { id: 'ou_derek', name: 'Derek Lin', source: 'lark', workspaceId: 'cli_app1' },
        {
          id: 'oc_existing',
          name: 'Product Eng',
          kind: 'group',
          source: 'lark',
          workspaceId: 'cli_app1'
        }
      ]
    }
    hostBots = [botWithDerek]

    const groupOnlyDialog = await openConfirm({
      botName: 'Scout',
      details: { bot: botWithDerek, connector: 'lark', workspaceId: 'cli_app1' },
      people: [{ id: 'oc_release', name: 'Release Ops', group: true }],
      connector: 'Feishu',
      workspace: 'Northstar Labs'
    })
    expect(groupOnlyDialog.textContent).toContain(
      'Only you and invited people can approve its prompts'
    )
    expect(groupOnlyDialog.textContent).not.toContain('Only you can approve its prompts')
    cleanup()

    const mixedDialog = await openConfirm({
      botName: 'Scout',
      details: { bot: botWithDerek, connector: 'lark', workspaceId: 'cli_app1' },
      people: [
        { id: 'ou_nora', name: 'Nora Reyes' },
        { id: 'oc_release', name: 'Release Ops', group: true }
      ],
      connector: 'Feishu',
      workspace: 'Northstar Labs'
    })
    expect(mixedDialog.textContent).toContain('Only you and invited people can approve its prompts')
    expect(mixedDialog.textContent).not.toContain('Only you and Nora can approve its prompts')
    cleanup()

    // Members on other workspaces, other connectors, or group-only entries do not count as approvers here.
    const otherWorkspaceDialog = await openConfirm({
      botName: 'Scout',
      details: { bot: botWithDerek, connector: 'lark', workspaceId: 'cli_app2' },
      people: [{ id: 'oc_release', name: 'Release Ops', group: true }],
      connector: 'Feishu',
      workspace: 'Northstar Labs'
    })
    expect(otherWorkspaceDialog.textContent).toContain('Only you can approve its prompts')
  })

  it('renders Discord role confirm with Variant C scope note and owner-only approval', async () => {
    const dialog = await openConfirm({
      botName: 'Scout',
      details: { bot: BOT, connector: 'discord' },
      people: [{ id: '&123', name: '@Release Crew', role: true }],
      connector: 'Discord',
      workspace: 'Northstar HQ'
    })

    expect(dialog.textContent).toContain('Give @Release Crew access to Scout?')
    expect(dialog.textContent).toContain('Discord (Northstar HQ)')
    expect(dialog.textContent).toContain('Only you can approve its prompts')
    expect(dialog.textContent).toContain(
      'Anyone with @Release Crew in Northstar HQ — including people added later — can ask Scout.'
    )
    expect(dialog.textContent).not.toContain('Approvals still require you')
    expect(dialog.querySelector('svg.lucide-users')).not.toBeNull()
  })

  it('keeps Discord role rows unchanged (role tag, deleted role, roleNote) with aligned inset rows', async () => {
    const discordBot: Bot = {
      ...BOT,
      members: [
        { id: 'u1', name: 'Nora Reyes', source: 'discord', workspaceId: 'g1' },
        { id: '&1', name: '@Engineering', kind: 'role', source: 'discord', workspaceId: 'g1' },
        { id: '&2', name: '@OldRole', kind: 'role', source: 'discord', workspaceId: 'g1' }
      ]
    }
    const discordService: BotWhoCanAskService = {
      listed: (m) => [...m],
      stamp: { source: 'discord', workspaceId: 'g1' },
      max: 50,
      search: async () => ({ ok: true, value: { members: [], complete: true } }),
      errorMessage: (c) => c,
      searchPlaceholder: 'Search',
      rolesHeading: 'Discord roles',
      peopleHeading: 'Seen in Northstar HQ',
      addLabel: 'Add people or Discord roles',
      roleMeta: (id) => (id === '&1' ? { color: 0x5865f2, deleted: false } : { deleted: true }),
      noMatch: () => ({ title: 'None', detail: '' }),
      ownerId: 'owner',
      ownerName: 'Maya Lin',
      kind: 'discord',
      connector: 'Discord',
      workspace: 'Northstar HQ',
      outsiders: 'Everyone else in Northstar HQ gets a reply to ask you.',
      notYet: '',
      accessRequests: null
    }

    const { container } = render(
      <ConfirmationDialogProvider>
        <BotWhoCanAskInsetList bot={discordBot} service={discordService} />
      </ConfirmationDialogProvider>
    )

    await waitFor(() => {
      expect(screen.getByText('@Engineering')).toBeTruthy()
    })
    expect(screen.getByText('Discord role')).toBeTruthy()
    expect(screen.getByText('Deleted role')).toBeTruthy()
    expect(screen.getByText('@OldRole').className).toContain('line-through')
    expect(
      screen.getByText(
        'Anyone with @Engineering in Northstar HQ can ask Scout and use its tools. Approvals still need you.'
      )
    ).toBeTruthy()
    const rows = [...container.querySelectorAll('[data-inset-row]')]
    expect(rows.every((row) => row.className.includes('px-3'))).toBe(true)
  })

  it('adjusts BotAccessReach approval notes for role-only, group-only, and mixed lists', () => {
    const ask = { mode: 'ask' as const, fellBackFrom: null }
    expect(botPermissionNotes('claude', ask, 'asker')).toEqual(['whoeverAskedApproves'])
    expect(botPermissionNotes('claude', ask, 'owner')).toEqual(['onlyYouApprove'])
    expect(botPermissionNotes('claude', ask, 'people-only')).toEqual(['peopleOrOwnerApprove'])

    const roleOnlyBot: Bot = {
      ...BOT,
      members: [
        { id: '&1', name: '@Engineering', kind: 'role', source: 'discord', workspaceId: 'g1' }
      ]
    }
    const discordService: BotWhoCanAskService = {
      listed: (m) => [...m],
      stamp: { source: 'discord', workspaceId: 'g1' },
      max: 50,
      search: async () => ({ ok: true, value: { members: [], complete: true } }),
      errorMessage: (c) => c,
      searchPlaceholder: 'Search',
      rolesHeading: 'Discord roles',
      peopleHeading: 'Seen in Northstar HQ',
      noMatch: () => ({ title: 'None', detail: '' }),
      ownerId: 'owner',
      ownerName: 'Maya Lin',
      kind: 'discord',
      connector: 'Discord',
      workspace: 'Northstar HQ',
      outsiders: 'Everyone else in Northstar HQ gets a reply to ask you.',
      notYet: '',
      accessRequests: null
    }
    const view = render(
      <ConfirmationDialogProvider>
        <BotWhoCanAskList bot={roleOnlyBot} service={discordService} />
      </ConfirmationDialogProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'What Scout can reach' }))
    expect(screen.getByText(/If it asks, only you can approve\./)).toBeTruthy()

    const mixedBot: Bot = {
      ...BOT,
      members: [
        ...roleOnlyBot.members,
        { id: 'u1', name: 'Nora Reyes', source: 'discord', workspaceId: 'g1' }
      ]
    }
    view.rerender(
      <ConfirmationDialogProvider>
        <BotWhoCanAskList bot={mixedBot} service={discordService} />
      </ConfirmationDialogProvider>
    )
    expect(screen.getByText(/If it asks, only you and invited people can approve\./)).toBeTruthy()
  })
})
