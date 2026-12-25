// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { DndContext } from '@dnd-kit/core'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../ui/tooltip'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { useAppStore } from '@/store/index'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { status } from '@/components/sidebar/worktree-list/listing/host-status-test-fixtures'
import { EMULATOR_SHARED_WORKSPACE_STREAM_CAPABILITY } from '../../../../shared/remote-runtime/protocol/emulator-runtime-capabilities'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import TabBar from './TabBar'

const SHARED_ENVIRONMENT = 'shared-ivy'
const GROUP_ID = 'home-group'
let uninstall: (() => void) | null = null

// What the owner's computer answers the menu's reads with; every other host call never answers.
const host = vi.hoisted((): { shells: string[]; agents: { agent: string }[] } => ({
  shells: [],
  agents: [{ agent: 'codex' }]
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (_target: unknown, method: string) =>
    method === 'session.tabs.terminalShellChoices'
      ? Promise.resolve({ shells: host.shells })
      : method === 'bots.agentChoices'
        ? Promise.resolve({ newChatAgents: host.agents })
        : new Promise(() => {})
}))

// The bar's other bridge reads never answer, and its listeners never hear anything.
function bridge(): unknown {
  const pending = new Promise<never>(() => {})
  const call = (): Promise<unknown> => pending
  type BridgeNamespace = Record<string, unknown>
  const namespace = (fields: BridgeNamespace = {}): BridgeNamespace =>
    new Proxy(fields, {
      get: (target, key) =>
        typeof key !== 'string'
          ? undefined
          : key in target
            ? target[key]
            : /^on[A-Z]/.test(key)
              ? () => () => {}
              : call
    })
  const namespaces: Record<string, BridgeNamespace> = {
    sharedBotHosts: namespace({
      list: () =>
        Promise.resolve({
          hosts: [
            {
              environmentId: SHARED_ENVIRONMENT,
              shareId: 'share-ivy',
              botId: 'ivy',
              botName: 'Ivy',
              ownerName: 'Owner',
              link: 'live',
              holds: true,
              held: []
            }
          ],
          sharing: true
        }),
      onChanged: () => () => {},
      call
    })
  }
  return new Proxy(namespaces, {
    get: (target, key) => (typeof key === 'string' && key in target ? target[key] : namespace())
  })
}

// The + menu's body is a lazy chunk; load it once up front so a cold transform (slow CI
// workers) is not charged to the first menu open's wait.
beforeAll(async () => {
  await import('./create-menu/TabBarNewTabMenuContent')
})

beforeEach(() => {
  vi.stubGlobal('api', bridge())
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  )
})
afterEach(() => {
  host.shells = []
  useAppStore.setState({ settings: null })
  cleanup()
  uninstall?.()
  uninstall = null
  vi.unstubAllGlobals()
})

/** `hostCapabilities`: what the shared workspace's host says it can do. */
async function openMenu(
  hostId: ExecutionHostId,
  hostCapabilities: string[] = [EMULATOR_SHARED_WORKSPACE_STREAM_CAPABILITY]
) {
  const bot: Bot = stampBotHost(hostId, {
    id: 'ivy',
    name: 'Ivy',
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'ivy',
    folderWorkspaceId: 'fw-ivy',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'chat-ivy',
    createdAt: 1,
    updatedAt: 1
  })
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  uninstall = installSharedBotHostCatalog()
  await act(async () => {
    await Promise.resolve()
  })
  setBotHostListing({ hosts: [{ hostId, state: 'live' }], updateNeeded: [] })
  publishBots([bot], { threadReplies: false, webhooks: undefined }, hostId)
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([
      [
        SHARED_ENVIRONMENT,
        { status: { ...status('runtime'), capabilities: hostCapabilities }, checkedAt: 1 }
      ]
    ]),
    activeWorktreeId: worktreeId,
    activeGroupIdByWorktree: { [worktreeId]: GROUP_ID },
    folderWorkspaces: [
      makeFolderWorkspace({
        id: bot.folderWorkspaceId,
        name: bot.name,
        folderPath: '/home/me/ivy',
        executionHostId: hostId
      })
    ]
  })
  const onNewTerminalTab = vi.fn()
  const onNewTerminalWithShell = vi.fn()
  const onNewBrowserTab = vi.fn()
  const onNewFileTab = vi.fn()
  const onOpenFileTab = vi.fn()
  const onNewSimulatorTab = vi.fn()
  const noop = (): void => {}
  const view = render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <DndContext>
          <TabBar
            tabs={[]}
            activeTabId={null}
            activeTabType="terminal"
            worktreeId={worktreeId}
            groupId={GROUP_ID}
            groupActiveTabId={null}
            expandedPaneByTabId={{}}
            showAgentLaunchItems
            onActivate={noop}
            onClose={noop}
            onCloseOthers={noop}
            onCloseToRight={noop}
            onCloseToLeft={noop}
            onNewTerminalTab={onNewTerminalTab}
            onNewTerminalWithShell={onNewTerminalWithShell}
            onNewBrowserTab={onNewBrowserTab}
            onNewFileTab={onNewFileTab}
            onOpenFileTab={onOpenFileTab}
            onNewSimulatorTab={onNewSimulatorTab}
            onOpenEntry={async () => {}}
            onSetCustomTitle={noop}
            onSetTabColor={noop}
            onTogglePaneExpand={noop}
          />
        </DndContext>
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
  const trigger = view.baseElement.querySelector('[data-contextual-tour-target="tab-create-menu"]')!
  const open = async (): Promise<void> => {
    await act(async () => {
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
      fireEvent.click(trigger)
    })
    // The menu's body is a lazy chunk; its rows draw once it loads.
    await vi.waitFor(() =>
      expect(view.baseElement.querySelector('[data-create-row-item]')).not.toBeNull()
    )
  }
  await open()
  const rowIds = [...view.baseElement.querySelectorAll('[data-create-row-item]')].map((node) =>
    node.getAttribute('data-create-row-item')
  )
  // Running an item closes the menu, as in the app, so each click opens it again.
  const click = async (id: string): Promise<void> => {
    if (!view.baseElement.querySelector('[data-create-row-item]')) {
      await open()
    }
    fireEvent.click(view.baseElement.querySelector(`[data-create-row-item="${id}"]`)!)
  }
  const search = (query: string): void => {
    fireEvent.change(view.getByRole('combobox'), { target: { value: query } })
  }
  return {
    view,
    rowIds,
    click,
    search,
    onNewTerminalTab,
    onNewTerminalWithShell,
    onNewBrowserTab,
    onNewFileTab,
    onOpenFileTab,
    onNewSimulatorTab
  }
}

const OWNER_ROW = [
  'terminal',
  'browser',
  'markdown',
  'open-markdown',
  'mobile-emulator',
  'mobile-emulator-device'
]

it('offers a teammate the owner’s terminal, browser, markdown and emulator, run as the owner’s are', async () => {
  const menu = await openMenu(toRuntimeExecutionHostId(SHARED_ENVIRONMENT))
  expect(menu.rowIds).toEqual(OWNER_ROW)
  await menu.click('terminal')
  expect(menu.onNewTerminalTab).toHaveBeenCalledTimes(1)
  await menu.click('browser')
  expect(menu.onNewBrowserTab).toHaveBeenCalledTimes(1)
  await menu.click('markdown')
  expect(menu.onNewFileTab).toHaveBeenCalledTimes(1)
  await menu.click('open-markdown')
  expect(menu.onOpenFileTab).toHaveBeenCalledTimes(1)
  await menu.click('mobile-emulator')
  expect(menu.onNewSimulatorTab).toHaveBeenCalledTimes(1)
})

it('offers no emulator on a shared workspace whose host cannot stream it to a collaborator', async () => {
  const menu = await openMenu(toRuntimeExecutionHostId(SHARED_ENVIRONMENT), [])
  expect(menu.rowIds).toEqual(['terminal', 'browser', 'markdown', 'open-markdown'])
})

it('keeps the owner’s create row as it was', async () => {
  const menu = await openMenu(LOCAL_EXECUTION_HOST_ID)
  expect(menu.rowIds).toEqual(OWNER_ROW)
})

it('gives a teammate tab search, offering the owner’s agents rather than this computer’s', async () => {
  const menu = await openMenu(toRuntimeExecutionHostId(SHARED_ENVIRONMENT))
  // This computer has not settled its own agents, so only the owner's answer offers Codex.
  menu.search('Codex')
  expect(await menu.view.findByRole('option', { name: /^Codex\b.*Ivy/ })).toBeTruthy()
  menu.search('Claude')
  await vi.waitFor(() =>
    expect(menu.view.queryByRole('option', { name: /^Claude Code\b.*Ivy/ })).toBeNull()
  )
})

it('offers a teammate a Windows host’s shells, and sends their pick as the host’s category', async () => {
  host.shells = ['powershell.exe', 'cmd.exe']
  // This computer prefers PowerShell 7; the host applies its own owner's choice to the category.
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/me'),
      terminalWindowsPowerShellImplementation: 'pwsh.exe'
    }
  })
  const menu = await openMenu(toRuntimeExecutionHostId(SHARED_ENVIRONMENT))
  await vi.waitFor(() =>
    expect(
      menu.view.baseElement.querySelector('[data-create-row-item="terminal:cmd.exe"]')
    ).not.toBeNull()
  )
  await menu.click('terminal:cmd.exe')
  expect(menu.onNewTerminalWithShell).toHaveBeenLastCalledWith('cmd.exe')
  await menu.click('terminal')
  expect(menu.onNewTerminalWithShell).toHaveBeenLastCalledWith('powershell.exe')
  expect(menu.onNewTerminalTab).not.toHaveBeenCalled()
})
