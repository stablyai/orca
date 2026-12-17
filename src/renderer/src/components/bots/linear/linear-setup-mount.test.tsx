// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { resetLinearSetupForTests } from '@/lib/bot-linear-setup-record'
import { refreshBotLinear } from '@/lib/bot-linear-state'
import { cancelConnectorConnect } from '@/lib/connector-connect-state'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { BotSchema, type Bot, type BotLinear } from '../../../../../shared/bot-types'
import type { ConnectorLinearWorkspace } from '../../../../../shared/connector-bot-linear-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { useConnectorSetup } from '../ConnectorSetupDialogs'
import { LinearSetupMount } from './LinearSetupMount'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const AUTHORIZE_URL = 'https://linear.app/oauth/authorize?client_id=test'
const INSTALL_URL = 'https://connector.example/linear/install'

function makeBot(id: string, name: string, overrides: Partial<Bot> = {}): Bot {
  return {
    ...BotSchema.parse({
      id,
      name,
      hostId: LOCAL_EXECUTION_HOST_ID,
      folder: id,
      folderWorkspaceId: `fw-${id}`,
      agent: 'claude',
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
      members: [],
      slack: null,
      linear: null,
      github: null,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000
    }),
    ...overrides
  }
}

function makeWorkspace(
  overrides: Partial<ConnectorLinearWorkspace> = {}
): ConnectorLinearWorkspace {
  return {
    workspaceId: 'ws-acme',
    name: 'Acme',
    urlKey: 'acme',
    installed: true,
    userId: 'L-alex',
    userName: 'Alex Kim',
    defaultBotId: null,
    ...overrides
  }
}

type ConnectResult =
  | { ok: true; value: { workspace?: { id: string; name?: string } } }
  | { ok: false; error: string }

function setupRuntime(initialWorkspaces: ConnectorLinearWorkspace[], bots: Bot[]) {
  let workspaces = [...initialWorkspaces]
  let connectorNeedsSignIn = false
  const botMap = new Map(bots.map((entry) => [entry.id, entry]))
  const updated: { botId: string; linearWorkspaces: BotLinear[] }[] = []
  let cancelCalls = 0
  let tripWait: PromiseWithResolvers<ConnectResult> | null = null
  let tripCounter = 0

  Reflect.set(window, 'api', {
    ui: { writeClipboardText: vi.fn(async () => {}) },
    shell: { openUrl: vi.fn(async () => {}) },
    runtime: {
      call: vi.fn(
        async ({ method, params }: { method: string; params?: Record<string, unknown> }) => {
          if (method === 'bots.list') {
            return {
              ok: true,
              result: {
                bots: [...botMap.values()],
                ...(connectorNeedsSignIn ? { connectorNeedsSignIn: true } : {})
              }
            }
          }
          if (method === 'bots.linear.state') {
            return {
              ok: true,
              result: {
                ok: true,
                value: { installUrl: INSTALL_URL, workspaces }
              }
            }
          }
          if (method === 'bots.linear.members') {
            return { ok: true, result: { ok: true, value: { members: [] } } }
          }
          if (method === 'bots.connect.start') {
            tripWait = Promise.withResolvers<ConnectResult>()
            const tripId = `00000000-0000-4000-8000-${String(++tripCounter).padStart(12, '0')}`
            return {
              ok: true,
              result: { ok: true, value: { tripId, authorizeUrl: AUTHORIZE_URL } }
            }
          }
          if (method === 'bots.connect.wait') {
            const result = await tripWait!.promise
            return { ok: true, result: { state: 'done', result } }
          }
          if (method === 'bots.connect.cancel') {
            cancelCalls += 1
            tripWait?.resolve({ ok: false, error: 'cancelled' })
            return { ok: true, result: { cancelled: true } }
          }
          if (method === 'bots.github.state') {
            return { ok: true, result: { ok: false, error: 'github_off' } }
          }
          if (method === 'bots.update') {
            const botId = String(params?.botId)
            const rawUpdates = params?.updates
            const rawWorkspaces =
              typeof rawUpdates === 'object' &&
              rawUpdates !== null &&
              'linearWorkspaces' in rawUpdates &&
              Array.isArray(rawUpdates.linearWorkspaces)
                ? rawUpdates.linearWorkspaces
                : []
            const linearWorkspaces: BotLinear[] = rawWorkspaces.flatMap((entry) =>
              typeof entry === 'object' &&
              entry !== null &&
              'workspaceId' in entry &&
              'workspaceName' in entry &&
              typeof entry.workspaceId === 'string' &&
              typeof entry.workspaceName === 'string'
                ? [
                    {
                      workspaceId: entry.workspaceId,
                      workspaceName: entry.workspaceName,
                      ...('urlKey' in entry && typeof entry.urlKey === 'string'
                        ? { urlKey: entry.urlKey }
                        : {})
                    }
                  ]
                : []
            )
            const current = botMap.get(botId)
            if (!current) {
              return { ok: false, error: { code: 'not_found', message: 'Bot not found' } }
            }
            const next: Bot = {
              ...current,
              linearWorkspaces,
              linear: linearWorkspaces[0] ?? null
            }
            botMap.set(botId, next)
            updated.push({ botId, linearWorkspaces })
            return { ok: true, result: { bot: next } }
          }
          return { ok: false, error: { code: 'runtime_error', message: method } }
        }
      )
    }
  })

  return {
    setWorkspaces: (next: ConnectorLinearWorkspace[]) => {
      workspaces = next
    },
    setConnectorNeedsSignIn: (next: boolean) => {
      connectorNeedsSignIn = next
    },
    deleteBotOnHost: (botId: string) => {
      botMap.delete(botId)
    },
    completeSignIn: (workspace: ConnectorLinearWorkspace) => {
      workspaces = [...workspaces.filter((w) => w.workspaceId !== workspace.workspaceId), workspace]
      tripWait?.resolve({
        ok: true,
        value: { workspace: { id: workspace.workspaceId, name: workspace.name } }
      })
    },
    updated,
    getCancelCalls: () => cancelCalls
  }
}

function SidebarConnectorPanel({ bot }: { bot: Bot }) {
  const setup = useConnectorSetup(bot)
  return (
    <aside data-testid="right-sidebar-connectors">
      <button type="button" onClick={() => setup.start('linear')}>
        Add Linear
      </button>
      {setup.dialogs}
    </aside>
  )
}

function AppShellHarness({ bot, sidebarOpen }: { bot: Bot; sidebarOpen: boolean }) {
  return (
    <ConfirmationDialogProvider>
      <TooltipProvider>
        {sidebarOpen ? <SidebarConnectorPanel bot={bot} /> : null}
        <LinearSetupMount />
      </TooltipProvider>
    </ConfirmationDialogProvider>
  )
}

async function flush(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

async function startInOrcaBrowser(): Promise<void> {
  const openInTrigger = screen.getByRole('button', { name: 'Open in…' })
  fireEvent.pointerDown(openInTrigger)
  fireEvent.click(openInTrigger)
  await flush()

  const orcaBrowserOption = screen.getByRole('menuitem', {
    name: /Orca browser on this computer/
  })
  fireEvent.click(orcaBrowserOption)
  await flush(12)
}

let savedApi: unknown
let mainLayout: TabsDrawnFromMain | null = null

beforeAll(async () => {
  await Promise.all([
    import('./LinearSetupSurface'),
    import('@/lib/browser/workspace/workspace-browser-tab-open')
  ])
})

beforeEach(async () => {
  savedApi = window.api
  useAppStore.setState(
    {
      ...useAppStore.getInitialState(),
      activeView: 'terminal',
      settings: { ...getDefaultSettings('/home/fixture'), floatingTerminalEnabled: false },
      orcaProfileAuthStatus: {
        activeProfileId: 'fixture',
        configured: true,
        state: 'connected',
        persistence: 'encrypted',
        cloud: {
          cloudProfileId: 'profile-1',
          userId: 'user-1',
          email: 'owner@example.com',
          displayName: 'Owner',
          linkedAt: 1_700_000_000_000
        }
      }
    },
    true
  )
  setBotHostListing({
    hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
    updateNeeded: []
  })
  resetLinearSetupForTests()
  mainLayout = await drawTabsFromMain(useAppStore)
})

afterEach(() => {
  cleanup()
  cancelConnectorConnect(LOCAL_EXECUTION_HOST_ID, 'linear')
  resetLinearSetupForTests()
  mainLayout?.close()
  mainLayout = null
  Reflect.set(window, 'api', savedApi)
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.restoreAllMocks()
})

function seedBotWorkspace(bot: Bot): void {
  publishBots([bot], { threadReplies: false, webhooks: undefined }, LOCAL_EXECUTION_HOST_ID)
  const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: workspaceId,
    folderWorkspaces: [
      makeFolderWorkspace({
        id: bot.folderWorkspaceId,
        folderPath: `/work/${bot.folder}`,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      })
    ]
  })
}

describe('Linear setup outside the right sidebar', () => {
  it('survives closing the sidebar during sign-in and saves the workspace once with confirmation', async () => {
    const bot = makeBot('bot-triage', 'Triage')
    seedBotWorkspace(bot)
    const runtime = setupRuntime([], [bot])
    await refreshBotLinear(LOCAL_EXECUTION_HOST_ID)

    const { rerender } = render(<AppShellHarness bot={bot} sidebarOpen />)
    fireEvent.click(screen.getByRole('button', { name: 'Add Linear' }))
    await flush()

    await startInOrcaBrowser()
    expect(screen.getByText('Adding Triage to Linear')).toBeTruthy()

    // Close the right sidebar mid sign-in: the pill stays visible.
    rerender(<AppShellHarness bot={bot} sidebarOpen={false} />)
    await flush()
    expect(screen.queryByTestId('right-sidebar-connectors')).toBeNull()
    expect(screen.getByText('Adding Triage to Linear')).toBeTruthy()

    // Sign-in finishes: one save, one confirmation, no second Add needed.
    runtime.completeSignIn(makeWorkspace())
    await flush(12)

    expect(runtime.updated).toEqual([
      {
        botId: bot.id,
        linearWorkspaces: [{ workspaceId: 'ws-acme', workspaceName: 'Acme', urlKey: 'acme' }]
      }
    ])
    expect(screen.getByText('Triage is on Linear')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy()

    // Extra renders never consume the result a second time.
    rerender(<AppShellHarness bot={bot} sidebarOpen />)
    await flush()
    expect(runtime.updated).toHaveLength(1)
  })

  it('activates nothing when cancelled explicitly from the pill or waiting dialog', async () => {
    const bot = makeBot('bot-triage', 'Triage')
    seedBotWorkspace(bot)
    const runtime = setupRuntime([], [bot])
    await refreshBotLinear(LOCAL_EXECUTION_HOST_ID)

    const { rerender } = render(<AppShellHarness bot={bot} sidebarOpen />)
    fireEvent.click(screen.getByRole('button', { name: 'Add Linear' }))
    await flush()

    await startInOrcaBrowser()
    rerender(<AppShellHarness bot={bot} sidebarOpen={false} />)
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'Stop adding Triage to Linear' }))
    await flush()

    expect(runtime.getCancelCalls()).toBe(1)
    expect(screen.queryByText('Adding Triage to Linear')).toBeNull()

    // Even if a late workspace link lands afterward, nothing is activated.
    runtime.completeSignIn(makeWorkspace())
    await flush()

    expect(runtime.updated).toEqual([])
    expect(screen.queryByText('Triage is on Linear')).toBeNull()
  })

  it('saves nothing if the target is deleted mid-flow before or during sign-in completion', async () => {
    const bot = makeBot('bot-triage', 'Triage')
    seedBotWorkspace(bot)
    const runtime = setupRuntime([], [bot])
    await refreshBotLinear(LOCAL_EXECUTION_HOST_ID)

    const { rerender } = render(<AppShellHarness bot={bot} sidebarOpen />)
    fireEvent.click(screen.getByRole('button', { name: 'Add Linear' }))
    await flush()

    await startInOrcaBrowser()
    rerender(<AppShellHarness bot={bot} sidebarOpen={false} />)
    await flush()
    expect(screen.getByText('Adding Triage to Linear')).toBeTruthy()

    // Deleted on host and removed from catalog mid sign-in.
    runtime.deleteBotOnHost(bot.id)
    publishBots([], { threadReplies: false, webhooks: undefined }, LOCAL_EXECUTION_HOST_ID)
    await flush()

    expect(screen.queryByText('Adding Triage to Linear')).toBeNull()
    runtime.completeSignIn(makeWorkspace())
    await flush()

    expect(runtime.updated).toEqual([])
    expect(screen.queryByText('Triage is on Linear')).toBeNull()
  })

  it('re-reads the current target before saving and stops if deleted on the host before notice arrives', async () => {
    const bot = makeBot('bot-triage', 'Triage')
    seedBotWorkspace(bot)
    const runtime = setupRuntime([], [bot])
    await refreshBotLinear(LOCAL_EXECUTION_HOST_ID)

    const { rerender } = render(<AppShellHarness bot={bot} sidebarOpen />)
    fireEvent.click(screen.getByRole('button', { name: 'Add Linear' }))
    await flush()

    await startInOrcaBrowser()
    rerender(<AppShellHarness bot={bot} sidebarOpen={false} />)
    await flush()

    // Deleted on host without a prior catalog update; refreshBotHost detects removal before updateBot.
    runtime.deleteBotOnHost(bot.id)
    runtime.completeSignIn(makeWorkspace())
    await flush(12)

    expect(runtime.updated).toEqual([])
    expect(screen.queryByText('Triage is on Linear')).toBeNull()
  })

  it('stops without saving if the host signs out before saving', async () => {
    const bot = makeBot('bot-triage', 'Triage')
    seedBotWorkspace(bot)
    const runtime = setupRuntime([], [bot])
    await refreshBotLinear(LOCAL_EXECUTION_HOST_ID)

    const { rerender } = render(<AppShellHarness bot={bot} sidebarOpen />)
    fireEvent.click(screen.getByRole('button', { name: 'Add Linear' }))
    await flush()

    await startInOrcaBrowser()
    rerender(<AppShellHarness bot={bot} sidebarOpen={false} />)
    await flush()

    runtime.setConnectorNeedsSignIn(true)
    runtime.completeSignIn(makeWorkspace())
    await flush(12)

    expect(runtime.updated).toEqual([])
    expect(screen.queryByText('Triage is on Linear')).toBeNull()
  })

  it('stops without saving if this desktop signs out of Orca Cloud mid-flow', async () => {
    const bot = makeBot('bot-triage', 'Triage')
    seedBotWorkspace(bot)
    const runtime = setupRuntime([], [bot])
    await refreshBotLinear(LOCAL_EXECUTION_HOST_ID)

    const { rerender } = render(<AppShellHarness bot={bot} sidebarOpen />)
    fireEvent.click(screen.getByRole('button', { name: 'Add Linear' }))
    await flush()

    await startInOrcaBrowser()
    rerender(<AppShellHarness bot={bot} sidebarOpen={false} />)
    await flush()

    act(() => {
      useAppStore.setState({
        orcaProfileAuthStatus: {
          activeProfileId: 'fixture',
          configured: true,
          state: 'local',
          persistence: 'none'
        }
      })
    })
    await flush()

    runtime.completeSignIn(makeWorkspace())
    await flush(12)

    expect(runtime.updated).toEqual([])
    expect(screen.queryByText('Triage is on Linear')).toBeNull()
  })

  it('keeps the admin install check after closing the sidebar during sign-in', async () => {
    const bot = makeBot('bot-triage', 'Triage')
    seedBotWorkspace(bot)
    const runtime = setupRuntime([], [bot])
    await refreshBotLinear(LOCAL_EXECUTION_HOST_ID)

    const { rerender } = render(<AppShellHarness bot={bot} sidebarOpen />)
    fireEvent.click(screen.getByRole('button', { name: 'Add Linear' }))
    await flush()

    await startInOrcaBrowser()
    rerender(<AppShellHarness bot={bot} sidebarOpen={false} />)
    await flush()

    runtime.completeSignIn(makeWorkspace({ installed: false }))
    await flush(12)

    expect(runtime.updated).toEqual([])
    expect(screen.getByRole('button', { name: 'Copy admin link' })).toBeTruthy()
  })
})
