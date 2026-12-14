// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type * as SharedBotHostCatalog from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { SidebarBotsSection } from './SidebarBotsSection'

vi.mock('./team-share/BotTeamShareDialogHost', () => ({
  BotTeamShareDialogHost: ({ bot }: { bot: Bot }) => <div role="dialog">{bot.id}</div>
}))

const rpcCalls: string[] = []
const clipboardWrites: string[] = []
let sharedHosts = new Set<string>()
let offlineHosts = new Set<string>()

vi.mock('@/lib/bot-host-views', () => ({
  useBotHostOffline: (hostId: string) => offlineHosts.has(hostId),
  useBotHostDown: (hostId: string) => (offlineHosts.has(hostId) ? 'offline' : null),
  isBotHostDown: (hostId: string) => offlineHosts.has(hostId),
  readBotHostDown: (hostId: string) => (offlineHosts.has(hostId) ? 'offline' : null)
}))

vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof SharedBotHostCatalog>()
  return {
    ...actual,
    useSharedBotHostOf: (hostId: string) =>
      sharedHosts.has(hostId) ? { hostId, ownerName: 'Maya' } : null
  }
})

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string, params?: unknown) => {
    rpcCalls.push(method)
    return method === 'bots.update' ? { bot: params } : { bots: [], groups: [] }
  }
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
  sidebarOrder: 10,
  revision: 1,
  createdAt: 1
})

let uninstallShared = (): void => {}
const confirmSpy = vi.fn(async () => false)

function setupSidebar(bots: Bot[], groups: BotGroup[] = [], sharing = false): Promise<void> {
  const homes = [
    ...bots.map((b) => ({
      id: b.folderWorkspaceId,
      name: b.name,
      path: `/bots/${b.folder}`,
      hostId: b.hostId
    })),
    ...groups.map((g) => ({
      id: g.folderWorkspaceId,
      name: g.name,
      path: `/bots/${g.id}`,
      hostId: g.hostId
    }))
  ]
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    settings: getDefaultSettings('/fixture'),
    folderWorkspaces: homes.map((h) =>
      makeFolderWorkspace({
        id: h.id,
        projectGroupId: 'bots',
        name: h.name,
        folderPath: h.path,
        executionHostId: h.hostId
      })
    )
  })
  publishBots(bots)
  publishBotGroups(groups)
  Reflect.set(window, 'api', {
    ui: { writeClipboardText: (text: string) => clipboardWrites.push(text) },
    sharedBotHosts: { list: async () => ({ hosts: [], sharing }), onChanged: () => () => {} },
    runtime: {
      call: async () => ({ ok: true, result: {} }),
      subscribe: async () => ({ unsubscribe: () => {} })
    }
  })
  return act(async () => {
    uninstallShared = installSharedBotHostCatalog()
  })
}

function renderAndSearch(query: string): HTMLInputElement {
  render(
    <ConfirmationDialogContext.Provider value={confirmSpy}>
      <TooltipProvider>
        <SidebarBotsSection onOpenBot={() => {}} />
      </TooltipProvider>
    </ConfirmationDialogContext.Provider>
  )
  fireEvent.click(screen.getByRole('button', { name: 'Search bots' }))
  const input = screen.getByRole('searchbox', { name: 'Search bots' }) as HTMLInputElement
  fireEvent.change(input, { target: { value: query } })
  return input
}

const searchRow = (entryKey: string): HTMLButtonElement =>
  document.querySelector<HTMLButtonElement>(`[data-bot-search-result="${entryKey}"]`)!

beforeEach(() => {
  rpcCalls.length = 0
  clipboardWrites.length = 0
  sharedHosts = new Set()
  offlineHosts = new Set()
  confirmSpy.mockReset().mockResolvedValue(false)
})

afterEach(() => {
  cleanup()
  uninstallShared()
  uninstallShared = () => {}
  publishBots([])
  publishBotGroups([])
  Reflect.deleteProperty(window, 'api')
  vi.restoreAllMocks()
})

describe('Bots sidebar search mode right-click context menu', () => {
  it('opens the bot context menu on right-click and runs actions cleanly in search mode', async () => {
    await setupSidebar(
      [botOf('vp-marketing', 'VP of Marketing'), botOf('docs', 'Docs Writer', 1)],
      [],
      true
    )
    renderAndSearch('vp')
    const row = searchRow('local/vp-marketing')
    expect(row).not.toBeNull()

    fireEvent.contextMenu(row)
    for (const name of [
      'Rename',
      'Bot settings…',
      'Share…',
      'Pause bot',
      'Copy Path',
      'Mark Unread',
      'Mute Notifications',
      'Delete bot'
    ]) {
      expect(screen.getByRole('menuitem', { name })).toBeTruthy()
    }

    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy Path' }))
    expect(clipboardWrites).toEqual(['/bots/vp-marketing'])
    expect(screen.getByRole('searchbox', { name: 'Search bots' })).toBeTruthy()

    fireEvent.contextMenu(row)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pause bot' }))
    expect(rpcCalls).toContain('bots.update')

    fireEvent.contextMenu(row)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mute Notifications' }))
    expect(useAppStore.getState().notificationsMutedByWorktree?.['folder:fw-vp-marketing']).toBe(
      true
    )

    fireEvent.contextMenu(row)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share…' }))
    expect(screen.getByRole('dialog').textContent).toBe('vp-marketing')
  })

  it('closes search and opens inline rename on the bot row when Rename is selected', async () => {
    await setupSidebar([botOf('vp-marketing', 'VP of Marketing')])
    renderAndSearch('vp')
    fireEvent.contextMenu(searchRow('local/vp-marketing'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))

    expect(screen.queryByRole('searchbox', { name: 'Search bots' })).toBeNull()
    expect(await screen.findByRole('textbox', { name: 'Rename workspace' })).toBeTruthy()
  })

  it('dismisses only the context menu on first Escape and preserves ArrowDown/ArrowUp navigation', async () => {
    await setupSidebar([
      botOf('vp-marketing', 'VP of Marketing', 0),
      botOf('vp-eng', 'VP of Engineering', 1)
    ])
    const input = renderAndSearch('vp')
    const first = searchRow('local/vp-marketing')
    const second = searchRow('local/vp-eng')

    input.focus()
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(second)
    fireEvent.keyDown(second, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(first)

    fireEvent.contextMenu(first)
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByRole('searchbox', { name: 'Search bots' })).toBeTruthy()
  })

  it('enforces shared-bot and offline-host restrictions in the search result context menu', async () => {
    await setupSidebar([botOf('vp-marketing', 'VP of Marketing')], [], true)

    sharedHosts.add(LOCAL_EXECUTION_HOST_ID)
    renderAndSearch('vp')
    fireEvent.contextMenu(searchRow('local/vp-marketing'))
    expect(screen.getByRole('menuitem', { name: 'Rename' }).getAttribute('aria-disabled')).toBe(
      'true'
    )
    expect(
      screen.getByRole('menuitem', { name: 'Mark Unread' }).getAttribute('aria-disabled')
    ).toBe('true')
    expect(screen.queryByRole('menuitem', { name: 'Bot settings…' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Delete bot' })).toBeNull()

    cleanup()
    sharedHosts.clear()
    offlineHosts.add(LOCAL_EXECUTION_HOST_ID)
    renderAndSearch('vp')
    fireEvent.contextMenu(searchRow('local/vp-marketing'))
    expect(screen.getByRole('menuitem', { name: 'Rename' }).getAttribute('aria-disabled')).toBe(
      'true'
    )
    expect(screen.getByRole('menuitem', { name: 'Pause bot' }).getAttribute('aria-disabled')).toBe(
      'true'
    )
    expect(screen.getByRole('menuitem', { name: 'Delete bot' }).getAttribute('aria-disabled')).toBe(
      'true'
    )
    expect(screen.getByRole('menuitem', { name: 'Copy Path' }).getAttribute('aria-disabled')).toBe(
      null
    )
  })

  it('opens the group context menu on right-click for group rows in search results', async () => {
    await setupSidebar(
      [botOf('alpha', 'Alpha'), botOf('beta', 'Beta', 1)],
      [groupOf('vp-council', 'VP Council', ['alpha', 'beta'])]
    )
    renderAndSearch('vp')
    const groupRow = searchRow('local/vp-council')
    expect(groupRow).not.toBeNull()

    fireEvent.contextMenu(groupRow)
    for (const name of [
      'Rename',
      'Manage members…',
      'Mark Unread',
      'Mute Notifications',
      'Delete group…'
    ]) {
      expect(screen.getByRole('menuitem', { name })).toBeTruthy()
    }
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete group…' }))
    expect(confirmSpy).toHaveBeenCalledTimes(1)

    fireEvent.contextMenu(groupRow)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    expect(screen.queryByRole('searchbox', { name: 'Search bots' })).toBeNull()
    expect(await screen.findByRole('textbox', { name: 'Rename workspace' })).toBeTruthy()
  })
})
