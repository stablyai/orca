// @vitest-environment happy-dom
// CR7-1: a Rename started from the search results must leave the target's row on screen once the
// search closes. Search lists the unfiltered `arranged`, so with a running filter on (G / F(x) keep
// only working bots) the idle target was hidden from `visibleRows`: its rename input never mounted.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SidebarBotsSectionContent } from './sidebar/SidebarBotsSectionContent'
import { BOT_FOLDER_KEY, notifyBotFolders } from './folders/bot-folder-preference'
import { botSidebarEntryKey } from './hosts/bot-sidebar-entry-keys'
import type { BotFolder } from './folders/bot-sidebar-folders'

const BOTS = [
  makeTestBot({ id: 'busy', name: 'Busy One', folderWorkspaceId: 'fw-busy', sidebarOrder: 0 }),
  makeTestBot({ id: 'idle', name: 'Idle One', folderWorkspaceId: 'fw-idle', sidebarOrder: 1 })
]
const keyOf = (id: string) => botSidebarEntryKey(BOTS.find((b) => b.id === id)!)
const leaf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

function folder(id: string, name: string, keys: string[]): BotFolder {
  return { id, name, icon: 'Layers', folded: false, keys }
}

function mountSection(layout?: { folders: BotFolder[] }, asyncLock = false): void {
  publishBots(BOTS, { threadReplies: false, webhooks: undefined })
  useAppStore.setState({
    folderWorkspaces: BOTS.map((b) =>
      makeFolderWorkspace({
        id: b.folderWorkspaceId,
        projectGroupId: 'bots',
        name: b.name,
        folderPath: `/home/me/.orca/bots/${b.id}`
      })
    ) as never,
    collapsedGroups: new Set<string>()
  })
  localStorage.setItem(
    BOT_FOLDER_KEY,
    JSON.stringify({
      folders: layout?.folders ?? [folder('fa', 'Alpha', ['busy', 'idle'].map(keyOf))],
      loose: []
    })
  )
  notifyBotFolders()
  // The real navigator.locks.request grants asynchronously (FIFO); the default stub grants at
  // once. An async grant is what exposes WB-1 (a restore queued behind the same lock).
  let chain = Promise.resolve()
  vi.stubGlobal('navigator', {
    userAgent: 'Mac',
    locks: {
      request: (_: string, run: () => boolean) =>
        asyncLock
          ? (() => {
              const next = chain.then(() => run())
              chain = next.then(
                () => undefined,
                () => undefined
              )
              return next
            })()
          : Promise.resolve(run())
    }
  })
  vi.stubGlobal('api', { ui: { set: async () => {} } })
  render(
    <ConfirmationDialogProvider>
      <TooltipProvider>
        <SidebarBotsSectionContent onOpenBot={() => {}} />
      </TooltipProvider>
    </ConfirmationDialogProvider>
  )
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('CR7-1: Rename from search under a running filter', () => {
  it('G on + search rename of an idle bot: the filter clears and the idle bot row shows a rename input', async () => {
    mountSection()
    // One working bot (busy) gives G its hit; idle stays hidden while G is on.
    const busyHome = folderWorkspaceKey('fw-busy')
    const row: AgentStatusEntry = {
      paneKey: `tab-busy:${leaf(1)}`,
      worktreeId: busyHome,
      state: 'working',
      prompt: '',
      stateStartedAt: 1,
      updatedAt: 1,
      stateHistory: []
    }
    act(() => {
      useAppStore.setState({
        tabsByWorktree: {
          [busyHome]: [
            {
              id: 'tab-busy',
              title: 'busy',
              kind: 'terminal',
              worktreeId: busyHome,
              groupId: 'g',
              executionHostId: 'local',
              panes: [{ id: leaf(1) }]
            }
          ]
        } as never,
        agentStatusByPaneKey: acceptedAgentStatuses([[row.paneKey, row]]) as never
      })
    })
    // Turn G on from the folder's running-bots badge.
    const dot = await screen.findByRole('button', { name: '1 bot running' })
    await act(async () => {
      fireEvent.click(dot)
    })
    // Under G only the working bot is listed; the idle bot's row is not drawn.
    await vi.waitFor(() => {
      expect(document.querySelector(`[data-bot-sidebar-entry="${keyOf('idle')}"]`)).toBeNull()
    })

    // Open the search and type the idle bot's name; pick Rename from its result menu.
    const searchButton = await screen.findByRole('button', { name: 'Search bots' })
    await act(async () => {
      fireEvent.click(searchButton)
    })
    const input = await screen.findByRole('searchbox')
    await act(async () => {
      fireEvent.change(input, { target: { value: 'Idle' } })
    })
    const result = await vi.waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>('[data-bot-search-result="local/idle"]')
      expect(el).not.toBeNull()
      return el!
    })
    await act(async () => {
      fireEvent.contextMenu(result)
    })
    const rename = await screen.findByRole('menuitem', { name: 'Rename' })
    await act(async () => {
      fireEvent.click(rename)
    })

    // Search closed, the filter was released to N, and the idle row's rename input mounted.
    await vi.waitFor(
      () => {
        expect(document.querySelector(`[data-bot-sidebar-entry="${keyOf('idle')}"]`)).not.toBeNull()
      },
      { timeout: 5000 }
    )
    await vi.waitFor(
      () => {
        // The rename editor renders inside the idle bot's own row.
        const idleEntry = document.querySelector(`[data-bot-sidebar-entry="${keyOf('idle')}"]`)!
        expect(idleEntry.querySelector('[data-worktree-title-inline-rename="editing"]')).not.toBeNull()
      },
      { timeout: 5000 }
    )
  })

  it('counter-case: without any filter, a rename from search still opens the row editor (control)', async () => {
    mountSection()
    const searchButton = await screen.findByRole('button', { name: 'Search bots' })
    await act(async () => {
      fireEvent.click(searchButton)
    })
    const input = await screen.findByRole('searchbox')
    await act(async () => {
      fireEvent.change(input, { target: { value: 'Busy' } })
    })
    const result = await vi.waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>('[data-bot-search-result="local/busy"]')
      expect(el).not.toBeNull()
      return el!
    })
    await act(async () => {
      fireEvent.contextMenu(result)
    })
    const rename = await screen.findByRole('menuitem', { name: 'Rename' })
    await act(async () => {
      fireEvent.click(rename)
    })
    await vi.waitFor(
      () => {
        const entry = document.querySelector(`[data-bot-sidebar-entry="${keyOf('busy')}"]`)!
        expect(entry.querySelector('[data-worktree-title-inline-rename="editing"]')).not.toBeNull()
      },
      { timeout: 5000 }
    )
  })

  it('G on + a folded folder that only has the idle bot: after Rename the folder opens and the input mounts', async () => {
    // Folders: fa holds the working bot; fb is folded and holds only the idle bot.
    mountSection({
      folders: [
        folder('fa', 'Alpha', [keyOf('busy')]),
        { ...folder('fb', 'Beta', [keyOf('idle')]), folded: true }
      ]
    })
    const busyHome = folderWorkspaceKey('fw-busy')
    const row: AgentStatusEntry = {
      paneKey: `tab-busy:${leaf(1)}`,
      worktreeId: busyHome,
      state: 'working',
      prompt: '',
      stateStartedAt: 1,
      updatedAt: 1,
      stateHistory: []
    }
    act(() => {
      useAppStore.setState({
        tabsByWorktree: {
          [busyHome]: [
            {
              id: 'tab-busy',
              title: 'busy',
              kind: 'terminal',
              worktreeId: busyHome,
              groupId: 'g',
              executionHostId: 'local',
              panes: [{ id: leaf(1) }]
            }
          ]
        } as never,
        agentStatusByPaneKey: acceptedAgentStatuses([[row.paneKey, row]]) as never
      })
    })
    const dot = await screen.findByRole('button', { name: '1 bot running' })
    await act(async () => {
      fireEvent.click(dot)
    })
    const searchButton = await screen.findByRole('button', { name: 'Search bots' })
    await act(async () => {
      fireEvent.click(searchButton)
    })
    const input = await screen.findByRole('searchbox')
    await act(async () => {
      fireEvent.change(input, { target: { value: 'Idle' } })
    })
    const result = await vi.waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>('[data-bot-search-result="local/idle"]')
      expect(el).not.toBeNull()
      return el!
    })
    await act(async () => {
      fireEvent.contextMenu(result)
    })
    const rename = await screen.findByRole('menuitem', { name: 'Rename' })
    await act(async () => {
      fireEvent.click(rename)
    })
    await vi.waitFor(
      () => {
        const idleEntry = document.querySelector(`[data-bot-sidebar-entry="${keyOf('idle')}"]`)
        expect(idleEntry).not.toBeNull()
        expect(idleEntry!.querySelector('[data-worktree-title-inline-rename="editing"]')).not.toBeNull()
      },
      { timeout: 4000 }
    )
  })

  it('WB-1: G unfolded a folder folded in N (hit), async lock: rename an idle bot in it → folder stays open and the input mounts', async () => {
    // fa is folded in N and holds busy (working) + idle. Entering G unfolds fa (a hit folder), so
    // by the rename the shared layout has fa open. The clear's S0_N restore wants fa folded again;
    // with an async lock the restore lands AFTER unfoldBotFolder looked at the layout (WB-1).
    mountSection(
      { folders: [{ ...folder('fa', 'Alpha', ['busy', 'idle'].map(keyOf)), folded: true }] },
      true
    )
    const busyHome = folderWorkspaceKey('fw-busy')
    const row: AgentStatusEntry = {
      paneKey: `tab-busy:${leaf(1)}`,
      worktreeId: busyHome,
      state: 'working',
      prompt: '',
      stateStartedAt: 1,
      updatedAt: 1,
      stateHistory: []
    }
    act(() => {
      useAppStore.setState({
        tabsByWorktree: {
          [busyHome]: [
            {
              id: 'tab-busy',
              title: 'busy',
              kind: 'terminal',
              worktreeId: busyHome,
              groupId: 'g',
              executionHostId: 'local',
              panes: [{ id: leaf(1) }]
            }
          ]
        } as never,
        agentStatusByPaneKey: acceptedAgentStatuses([[row.paneKey, row]]) as never
      })
    })
    const dot = await screen.findByRole('button', { name: '1 bot running' })
    await act(async () => {
      fireEvent.click(dot)
    })
    await vi.waitFor(() => {
      expect(document.querySelector(`[data-bot-sidebar-entry="${keyOf('busy')}"]`)).not.toBeNull()
    })
    const searchButton = await screen.findByRole('button', { name: 'Search bots' })
    await act(async () => {
      fireEvent.click(searchButton)
    })
    const input = await screen.findByRole('searchbox')
    await act(async () => {
      fireEvent.change(input, { target: { value: 'Idle' } })
    })
    const result = await vi.waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>('[data-bot-search-result="local/idle"]')
      expect(el).not.toBeNull()
      return el!
    })
    await act(async () => {
      fireEvent.contextMenu(result)
    })
    const rename = await screen.findByRole('menuitem', { name: 'Rename' })
    await act(async () => {
      fireEvent.click(rename)
    })
    await vi.waitFor(
      () => {
        const idleEntry = document.querySelector(`[data-bot-sidebar-entry="${keyOf('idle')}"]`)
        expect(idleEntry).not.toBeNull()
        expect(idleEntry!.querySelector('[data-worktree-title-inline-rename="editing"]')).not.toBeNull()
      },
      { timeout: 4000 }
    )
    // The folder ends up open (not folded back by the S0_N restore) once the lock settles.
    await vi.waitFor(
      () => {
        const saved = JSON.parse(localStorage.getItem(BOT_FOLDER_KEY) || '{}') as {
          folders?: { id: string; folded: boolean }[]
        }
        expect(Object.fromEntries((saved.folders ?? []).map((f) => [f.id, f.folded]))).toEqual({
          fa: false
        })
      },
      { timeout: 2000, interval: 20 }
    )
  })
})
