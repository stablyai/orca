// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { SidebarBotGroupsSection } from './SidebarBotGroupsSection'
import { SidebarBotsSection } from './SidebarBotsSection'
import { canRevealBotSidebarEntry, setBotSidebarSearchHasQuery } from './reveal-bot-sidebar-row'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async () => ({ bots: [], groups: [], threadReplies: true })
}))

const botOf = (id: string, name: string, sidebarOrder = 0): Bot =>
  makeTestBot({ id, name, folder: id, folderWorkspaceId: `fw-${id}`, sidebarOrder })

const groupOf = (id: string, name: string, memberIds: string[]): BotGroup => ({
  id,
  name,
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: id,
  folderWorkspaceId: `fw-${id}`,
  members: memberIds.map((botId) => ({ botId, sessionId: `s-${botId}` })),
  replyMode: { kind: 'all' },
  threads: [],
  sidebarOrder: 0,
  revision: 1,
  createdAt: 1
})

const decline = async (): Promise<boolean> => false

function seedCatalog(bots: Bot[], groups: BotGroup[]): void {
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    settings: getDefaultSettings('/fixture'),
    folderWorkspaces: [
      ...bots.map((b) =>
        makeFolderWorkspace({
          id: b.folderWorkspaceId,
          projectGroupId: 'bots',
          name: b.name,
          folderPath: `/bots/${b.folder}`,
          executionHostId: b.hostId
        })
      ),
      ...groups.map((g) =>
        makeFolderWorkspace({
          id: g.folderWorkspaceId,
          projectGroupId: 'bots',
          name: g.name,
          folderPath: `/bots/${g.folder}`,
          executionHostId: g.hostId
        })
      )
    ]
  })
  publishBots(bots)
  publishBotGroups(groups)
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  setBotSidebarSearchHasQuery(false, 'bots')
  setBotSidebarSearchHasQuery(false, 'bot-groups')
  cleanup()
  publishBots([])
  publishBotGroups([])
  vi.restoreAllMocks()
})

describe('SidebarBotGroupsSection and Bots separation', () => {
  it('always shows the Bot Groups header, compact empty state, and disabled + button under two bots', () => {
    seedCatalog([botOf('solo', 'Solo Bot')], [])
    render(
      <ConfirmationDialogContext.Provider value={decline}>
        <TooltipProvider>
          <SidebarBotGroupsSection onOpenBot={() => {}} />
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )

    expect(screen.getByText('Bot Groups')).toBeTruthy()
    expect(screen.getByText('No bot groups yet')).toBeTruthy()
    const createButton = screen.getByRole('button', {
      name: 'New group. A group needs at least two bots.'
    })
    expect(createButton.hasAttribute('disabled')).toBe(true)
  })

  it('enables the + button once two bots exist and separates Bots from Bot Groups without overlap', async () => {
    seedCatalog(
      [botOf('alpha', 'Alpha Bot', 0), botOf('beta', 'Beta Bot', 1)],
      [groupOf('group-council', 'Council Group', ['alpha', 'beta'])]
    )
    render(
      <ConfirmationDialogContext.Provider value={decline}>
        <TooltipProvider>
          <SidebarBotsSection onOpenBot={() => {}} />
          <SidebarBotGroupsSection onOpenBot={() => {}} />
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )

    const botsList = document.querySelector<HTMLElement>(
      '[data-bot-sidebar-list]:not([data-bot-groups-sidebar-list])'
    )
    const groupsList = document.querySelector<HTMLElement>('[data-bot-groups-sidebar-list]')
    expect(botsList).not.toBeNull()
    expect(groupsList).not.toBeNull()

    expect(botsList?.querySelector('[data-bot-sidebar-entry="local/alpha"]')).not.toBeNull()
    expect(botsList?.querySelector('[data-bot-sidebar-entry="local/beta"]')).not.toBeNull()
    expect(botsList?.querySelector('[data-bot-sidebar-entry="local/group-council"]')).toBeNull()

    expect(
      groupsList?.querySelector('[data-bot-sidebar-entry="local/group-council"]')
    ).not.toBeNull()
    expect(groupsList?.querySelector('[data-bot-sidebar-entry="local/alpha"]')).toBeNull()

    const createButton = screen.getByRole('button', { name: 'New group' })
    expect(createButton.hasAttribute('disabled')).toBe(false)
    await act(async () => {
      fireEvent.click(createButton)
    })
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })

  it('isolates search query reveal gating between Bots and Bot Groups', () => {
    seedCatalog(
      [botOf('alpha', 'Alpha Bot', 0), botOf('beta', 'Beta Bot', 1)],
      [groupOf('group-council', 'Council Group', ['alpha', 'beta'])]
    )
    useAppStore.setState({ sidebarOpen: true })
    const botEntry = {
      kind: 'bot' as const,
      paused: false,
      hostId: LOCAL_EXECUTION_HOST_ID
    } as const
    const groupEntry = {
      kind: 'group' as const,
      paused: false,
      hostId: LOCAL_EXECUTION_HOST_ID
    } as const

    setBotSidebarSearchHasQuery(true, 'bot-groups')
    expect(canRevealBotSidebarEntry(botEntry)).toBe(true)
    expect(canRevealBotSidebarEntry(groupEntry)).toBe(false)

    setBotSidebarSearchHasQuery(false, 'bot-groups')
    setBotSidebarSearchHasQuery(true, 'bots')
    expect(canRevealBotSidebarEntry(botEntry)).toBe(false)
    expect(canRevealBotSidebarEntry(groupEntry)).toBe(true)
  })

  it('keeps Bots multi-selection scoped to the Bots list even when Bot Groups is rendered above Bots', async () => {
    seedCatalog(
      [botOf('alpha', 'Alpha Bot', 0), botOf('beta', 'Beta Bot', 1)],
      [groupOf('group-council', 'Council Group', ['alpha', 'beta'])]
    )
    render(
      <ConfirmationDialogContext.Provider value={decline}>
        <TooltipProvider>
          <SidebarBotGroupsSection onOpenBot={() => {}} />
          <SidebarBotsSection onOpenBot={() => {}} />
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )

    const botsList = document.querySelector<HTMLElement>(
      '[data-bot-sidebar-list]:not([data-bot-groups-sidebar-list])'
    )
    const alphaCard = botsList?.querySelector<HTMLElement>(
      '[data-bot-sidebar-entry="local/alpha"] [data-worktree-card-surface]'
    )
    const betaCard = botsList?.querySelector<HTMLElement>(
      '[data-bot-sidebar-entry="local/beta"] [data-worktree-card-surface]'
    )
    expect(alphaCard).not.toBeNull()
    expect(betaCard).not.toBeNull()

    await act(async () => {
      fireEvent.pointerDown(alphaCard!)
      fireEvent.click(alphaCard!, { ctrlKey: true })
    })
    await act(async () => {
      fireEvent.pointerDown(betaCard!)
      fireEvent.click(betaCard!, { ctrlKey: true })
    })

    expect(
      botsList?.querySelectorAll('[data-worktree-card-surface][aria-selected="true"]').length
    ).toBe(2)
  })
})
