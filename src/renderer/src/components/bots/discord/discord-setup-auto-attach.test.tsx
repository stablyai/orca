// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import {
  clearPendingDiscordInstall,
  readDiscordAwait,
  readPendingDiscordInstall,
  refreshBotDiscord,
  stopAwaitingDiscord
} from '@/lib/bot-discord-state'
import { useAppStore } from '@/store'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { BotSchema, type Bot, type BotDiscordServer } from '../../../../../shared/bot-types'
import type {
  ConnectorDiscordGuild,
  ConnectorDiscordState
} from '../../../../../shared/connector-bot-discord-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { DiscordSetupMount, useOwnedDiscordSetup } from './DiscordSetupMount'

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

const CALLBACK_URL = 'https://connector.example/discord/connect/callback'
const INVITE_URL = `https://discord.com/oauth2/authorize?client_id=99001&permissions=2048&scope=bot&redirect_uri=${encodeURIComponent(CALLBACK_URL)}&state=tok_test`
const USER_ID = '310000000000000001'
const GUILD_LEGACY = '410000000000000001'
const GUILD_HARBOR = '410000000000000002'
const GUILD_PINE = '410000000000000003'
const GUILD_RIVER = '410000000000000004'
const RIVER_ON_CEDAR = [
  { botId: 'bot-cedar', discordServers: [{ guildId: GUILD_RIVER, guildName: 'River Guild' }] }
]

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

function makeGuild(guildId: string, name: string, connectedAt = 100): ConnectorDiscordGuild {
  return {
    guildId,
    name,
    installed: true,
    joined: true,
    defaultBotId: null,
    connectedAt
  }
}

function setupRuntime(initialGuilds: ConnectorDiscordGuild[], bots: Bot[]) {
  let guilds = [...initialGuilds]
  let stateGate: Promise<void> | null = null
  const stateGateQueue: Promise<void>[] = []
  let clipboardGate: Promise<void> | null = null
  let failNextUpdate = false
  let updateGate: Promise<void> | null = null
  let updateAttempts = 0
  const copied: string[] = []
  const updated: { botId: string; discordServers: BotDiscordServer[] }[] = []
  let joinCalls = 0
  let stateCalls = 0
  let installCalls = 0
  const botMap = new Map(bots.map((entry) => [entry.id, entry]))

  const discordState = (): ConnectorDiscordState => ({
    allowed: true,
    canInstall: true,
    accounts: [{ userId: USER_ID, username: 'rpatel', displayName: 'Rina Patel' }],
    defaultBotId: null,
    guilds
  })

  Reflect.set(window, 'api', {
    ui: {
      writeClipboardText: vi.fn(async (text: string) => {
        if (clipboardGate) {
          await clipboardGate
        }
        copied.push(text)
      })
    },
    shell: { openUrl: vi.fn(async () => {}) },
    runtime: {
      call: vi.fn(
        async ({ method, params }: { method: string; params?: Record<string, unknown> }) => {
          if (method === 'bots.list') {
            return { ok: true, result: { bots: [...botMap.values()] } }
          }
          if (method === 'bots.discord.state') {
            const gate = stateGateQueue.shift() ?? stateGate
            if (gate) {
              await gate
            }
            stateCalls += 1
            return { ok: true, result: { ok: true, value: discordState() } }
          }
          if (method === 'bots.discord.guilds') {
            return {
              ok: true,
              result: {
                ok: true,
                value: {
                  guilds: guilds.map((g) => ({
                    guildId: g.guildId,
                    name: g.name,
                    joined: g.joined
                  }))
                }
              }
            }
          }
          if (method === 'bots.discord.install') {
            installCalls += 1
            return {
              ok: true,
              result: {
                ok: true,
                value: { authorizeUrl: INVITE_URL, expiresAt: Date.now() + 600_000 }
              }
            }
          }
          if (method === 'bots.discord.join') {
            joinCalls += 1
            return { ok: true, result: { ok: true, value: { guild: guilds[0] } } }
          }
          if (method === 'bots.github.state') {
            return { ok: true, result: { ok: false, error: 'github_off' } }
          }
          if (method === 'bots.update') {
            updateAttempts += 1
            if (updateGate) {
              await updateGate
            }
            if (failNextUpdate) {
              failNextUpdate = false
              return { ok: false, error: { code: 'runtime_error', message: 'save_failed' } }
            }
            const botId = String(params?.botId)
            const rawUpdates = params?.updates
            const rawServers =
              typeof rawUpdates === 'object' &&
              rawUpdates !== null &&
              'discordServers' in rawUpdates &&
              Array.isArray(rawUpdates.discordServers)
                ? rawUpdates.discordServers
                : []
            const discordServers: BotDiscordServer[] = rawServers.flatMap((entry) =>
              typeof entry === 'object' &&
              entry !== null &&
              'guildId' in entry &&
              'guildName' in entry &&
              typeof entry.guildId === 'string' &&
              typeof entry.guildName === 'string'
                ? [{ guildId: entry.guildId, guildName: entry.guildName }]
                : []
            )
            const current = botMap.get(botId) ?? bots[0]!
            const next = { ...current, discordServers }
            botMap.set(botId, next)
            updated.push({ botId, discordServers })
            return { ok: true, result: { bot: next } }
          }
          return { ok: false, error: { code: 'runtime_error', message: method } }
        }
      )
    }
  })

  return {
    setGuilds: (next: ConnectorDiscordGuild[]) => {
      guilds = next
    },
    setStateGate: (gate: Promise<void> | null) => {
      stateGate = gate
    },
    enqueueStateGate: (gate: Promise<void>) => {
      stateGateQueue.push(gate)
    },
    setClipboardGate: (gate: Promise<void> | null) => {
      clipboardGate = gate
    },
    setFailNextUpdate: (fail: boolean) => {
      failNextUpdate = fail
    },
    setUpdateGate: (gate: Promise<void> | null) => {
      updateGate = gate
    },
    copied,
    updated,
    getUpdateAttempts: () => updateAttempts,
    getJoinCalls: () => joinCalls,
    getStateCalls: () => stateCalls,
    getInstallCalls: () => installCalls
  }
}

function SettingsHost({ bots }: { bots: Bot[] }) {
  const activeView = useAppStore((state) => state.activeView)
  return (
    <ConfirmationDialogProvider>
      <TooltipProvider>
        {activeView === 'settings' && (
          <div>
            {bots.map((bot) => (
              <OpenDiscordButton key={bot.id} bot={bot} />
            ))}
          </div>
        )}
        <DiscordSetupMount />
      </TooltipProvider>
    </ConfirmationDialogProvider>
  )
}

function OpenDiscordButton({ bot }: { bot: Bot }) {
  const open = useOwnedDiscordSetup(bot)
  return (
    <button type="button" onClick={() => open()}>
      Open Discord for {bot.name}
    </button>
  )
}

function newServerRows(): HTMLElement[] {
  const list = screen.getByText('New since your invite').parentElement!
  return [...list.querySelectorAll<HTMLElement>(':scope > div')]
}

function newServerNames(): string[] {
  return newServerRows().map((row) => within(row).getByRole('button').previousSibling!.textContent!)
}

function addNewServer(name: string): void {
  const row = newServerRows().find((entry) => within(entry).queryByText(name))!
  fireEvent.click(within(row).getByRole('button', { name: 'Add' }))
}

async function flush(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(0)
    })
  }
}

async function stepAsideToOrcaBrowser() {
  const cedar = makeBot('bot-cedar', 'Cedar')
  publishBots([cedar], undefined, LOCAL_EXECUTION_HOST_ID)
  useAppStore.setState({
    folderWorkspaces: [
      makeFolderWorkspace({
        id: cedar.folderWorkspaceId,
        folderPath: `/work/${cedar.folder}`,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      })
    ]
  })
  const runtime = setupRuntime([], [cedar])
  render(<SettingsHost bots={[cedar]} />)
  fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
  await flush()
  const openInTrigger = screen.getByRole('button', { name: 'Open in…' })
  fireEvent.pointerDown(openInTrigger)
  fireEvent.click(openInTrigger)
  await flush()
  fireEvent.click(screen.getByRole('menuitem', { name: /Orca browser on this computer/ }))
  await flush(12)
  return runtime
}

let savedApi: unknown
let mainLayout: TabsDrawnFromMain | null = null

beforeAll(async () => {
  await Promise.all([
    import('./BotDiscordSetupDialog'),
    import('@/lib/browser/workspace/workspace-browser-tab-open')
  ])
})

beforeEach(async () => {
  savedApi = window.api
  useAppStore.setState(
    {
      ...useAppStore.getInitialState(),
      activeView: 'settings',
      settings: { ...getDefaultSettings('/home/fixture'), floatingTerminalEnabled: false }
    },
    true
  )
  setBotHostListing({
    hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
    updateNeeded: []
  })
  stopAwaitingDiscord(LOCAL_EXECUTION_HOST_ID)
  clearPendingDiscordInstall(LOCAL_EXECUTION_HOST_ID)
  mainLayout = await drawTabsFromMain(useAppStore)
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-09T12:00:00Z'))
})

afterEach(() => {
  cleanup()
  mainLayout?.close()
  mainLayout = null
  stopAwaitingDiscord(LOCAL_EXECUTION_HOST_ID)
  clearPendingDiscordInstall(LOCAL_EXECUTION_HOST_ID)
  Reflect.set(window, 'api', savedApi)
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Discord setup auto-attach paths', () => {
  it('starts watching when the Step 2 invite URL is copied and auto-attaches on approval', async () => {
    const cedar = makeBot('bot-cedar', 'Cedar')
    publishBots([cedar], undefined, LOCAL_EXECUTION_HOST_ID)
    const runtime = setupRuntime([], [cedar])
    await refreshBotDiscord(LOCAL_EXECUTION_HOST_ID)

    render(<SettingsHost bots={[cedar]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()

    const copyBtn = screen.getByRole('button', { name: 'Copy invite link' })
    expect(readDiscordAwait(LOCAL_EXECUTION_HOST_ID)).toBeNull()

    fireEvent.click(copyBtn)
    await flush()

    expect(runtime.copied).toEqual([INVITE_URL])
    expect(readDiscordAwait(LOCAL_EXECUTION_HOST_ID)).toBe('checking')

    runtime.setGuilds([makeGuild(GUILD_HARBOR, 'Harbor Ops', 200)])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_100)
    })
    await flush()

    expect(runtime.updated).toEqual([
      {
        botId: cedar.id,
        discordServers: [{ guildId: GUILD_HARBOR, guildName: 'Harbor Ops' }]
      }
    ])
    expect(runtime.getJoinCalls()).toBe(0)
    expect(readDiscordAwait(LOCAL_EXECUTION_HOST_ID)).toBeNull()
    expect(screen.getByText('Cedar is in Discord')).toBeTruthy()
  })

  it('keeps the setup dialog and watch alive when opening the invite in Orca browser and attaches on callback', async () => {
    const cedar = makeBot('bot-cedar', 'Cedar')
    const workspaceId = folderWorkspaceKey(cedar.folderWorkspaceId)
    publishBots([cedar], undefined, LOCAL_EXECUTION_HOST_ID)
    useAppStore.setState({
      activeView: 'settings',
      folderWorkspaces: [
        makeFolderWorkspace({
          id: cedar.folderWorkspaceId,
          folderPath: `/work/${cedar.folder}`,
          executionHostId: LOCAL_EXECUTION_HOST_ID
        })
      ]
    })
    const runtime = setupRuntime([], [cedar])
    await refreshBotDiscord(LOCAL_EXECUTION_HOST_ID)

    render(<SettingsHost bots={[cedar]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()

    expect(screen.getByRole('button', { name: 'Add to Discord' })).toBeTruthy()
    const openInTrigger = screen.getByRole('button', { name: 'Open in…' })
    fireEvent.pointerDown(openInTrigger)
    fireEvent.click(openInTrigger)
    await flush()

    const orcaBrowserOption = screen.getByRole('menuitem', {
      name: /Orca browser on this computer/
    })
    fireEvent.click(orcaBrowserOption)
    await flush(12)

    const afterOpen = useAppStore.getState()
    expect(afterOpen.activeView).toBe('terminal')
    expect(afterOpen.activeWorktreeId).toBe(workspaceId)
    expect(screen.queryByRole('button', { name: 'Open Discord for Cedar' })).toBeNull()
    expect(readDiscordAwait(LOCAL_EXECUTION_HOST_ID)).toBe('checking')
    expect(screen.getByText('Adding Cedar to Discord')).toBeTruthy()
    expect(runtime.getInstallCalls()).toBe(1)

    const tab = afterOpen.browserTabsByWorktree[workspaceId]?.[0]
    expect(tab).toBeDefined()
    runtime.setGuilds([makeGuild(GUILD_PINE, 'Pinecone Studio', 300)])

    await act(async () => {
      const current = useAppStore.getState()
      const pages = current.browserPagesByWorkspace[tab!.id] ?? []
      useAppStore.setState({
        browserPagesByWorkspace: {
          ...current.browserPagesByWorkspace,
          [tab!.id]: pages.map((page) => ({
            ...page,
            url: `${CALLBACK_URL}?guild_id=${GUILD_PINE}`
          }))
        }
      })
    })
    await flush()

    expect(runtime.updated).toEqual([
      {
        botId: cedar.id,
        discordServers: [{ guildId: GUILD_PINE, guildName: 'Pinecone Studio' }]
      }
    ])
    expect(runtime.getJoinCalls()).toBe(0)
    expect(readDiscordAwait(LOCAL_EXECUTION_HOST_ID)).toBeNull()
    expect(screen.getByText('Cedar is in Discord')).toBeTruthy()
  })

  it('offers a server connected while setup was closed instead of attaching it, only to the bot whose invite is pending', async () => {
    const cedar = makeBot('bot-cedar', 'Cedar')
    const birch = makeBot('bot-birch', 'Birch')
    publishBots([cedar, birch], undefined, LOCAL_EXECUTION_HOST_ID)
    const legacy = makeGuild(GUILD_LEGACY, 'Legacy Guild', 100)
    const runtime = setupRuntime([legacy], [cedar, birch])
    await refreshBotDiscord(LOCAL_EXECUTION_HOST_ID)

    render(<SettingsHost bots={[cedar, birch]} />)

    // Cedar opens setup, copies invite (baseline = {Legacy Guild}), then closes dialog.
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
    await flush()
    expect(readDiscordAwait(LOCAL_EXECUTION_HOST_ID)).toBe('checking')

    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!)
    await flush()
    expect(readDiscordAwait(LOCAL_EXECUTION_HOST_ID)).toBeNull()

    // While closed, River Guild connects: Cedar's own invite, or another agent's on another computer.
    runtime.setGuilds([legacy, makeGuild(GUILD_RIVER, 'River Guild', 400)])

    // Opening setup for a different bot (Birch) must NOT steal Cedar's newly installed guild.
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Birch' }))
    await flush()
    expect(runtime.updated).toEqual([])
    expect(screen.queryByText('New since your invite')).toBeNull()

    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!)
    await flush()

    // Cedar is offered River Guild by name, again after a new invite and another reopen.
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()
    expect(newServerNames()).toEqual(['River Guild'])
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_100)
    })
    await flush()
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!)
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()
    expect(newServerNames()).toEqual(['River Guild'])
    expect(runtime.updated).toEqual([])
    expect(screen.queryByText('Cedar is in Discord')).toBeNull()

    addNewServer('River Guild')
    await flush()

    expect(runtime.updated).toEqual(RIVER_ON_CEDAR)
    expect(runtime.getJoinCalls()).toBe(0)
    expect(screen.getByText('Cedar is in Discord')).toBeTruthy()
    expect(readPendingDiscordInstall(LOCAL_EXECUTION_HOST_ID, cedar.id)).toBeNull()
  })

  it('attaches a server approved while the open setup was stepped aside for the Orca browser', async () => {
    const runtime = await stepAsideToOrcaBrowser()

    // Expanding remounts the steps, whose fresh read is the first to see the server.
    runtime.setGuilds([makeGuild(GUILD_RIVER, 'River Guild', 400)])
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }))
    await flush()

    expect(runtime.updated).toEqual(RIVER_ON_CEDAR)
  })

  it.each([{ saveFails: false }, { saveFails: true }])(
    'saves an Orca browser approval once when setup comes back mid-save, with Add if it fails: $saveFails',
    async ({ saveFails }) => {
      const runtime = await stepAsideToOrcaBrowser()
      const read = Promise.withResolvers<void>()
      const save = Promise.withResolvers<void>()
      // The poll's read lands; the remounted steps' own read and the save stay in flight.
      runtime.enqueueStateGate(Promise.resolve())
      runtime.setStateGate(read.promise)
      runtime.setUpdateGate(save.promise)
      runtime.setFailNextUpdate(saveFails)
      runtime.setGuilds([makeGuild(GUILD_RIVER, 'River Guild', 400)])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_100)
      })
      await flush()
      expect(screen.queryByText('Adding Cedar to Discord')).toBeNull()
      save.resolve()
      await flush()
      read.resolve()
      await flush()
      expect(runtime.getUpdateAttempts()).toBe(1)

      if (saveFails) {
        expect(screen.queryByText('Cedar is in Discord')).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Add' }))
        await flush()
      }
      expect(runtime.updated).toEqual(RIVER_ON_CEDAR)
      expect(screen.getByText('Cedar is in Discord')).toBeTruthy()
    }
  )

  it("does not attach another Orca account's servers when the account changes while setup is open", async () => {
    const cedar = makeBot('bot-cedar', 'Cedar')
    publishBots([cedar], undefined, LOCAL_EXECUTION_HOST_ID)
    const runtime = setupRuntime([], [cedar])
    const signInAs = (userId: string) =>
      useAppStore.setState({
        orcaProfileAuthStatus: {
          activeProfileId: 'profile-1',
          configured: true,
          state: 'connected',
          persistence: 'encrypted',
          cloud: { cloudProfileId: 'cloud-1', userId, email: 'user@example.com', linkedAt: 1 }
        }
      })
    signInAs('user-a')
    render(<SettingsHost bots={[cedar]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
    await flush()

    runtime.setGuilds([makeGuild(GUILD_LEGACY, 'Legacy Guild', 100)])
    const readsAsFirstAccount = runtime.getStateCalls()
    await act(async () => signInAs('user-b'))
    await flush()

    expect(runtime.getStateCalls()).toBeGreaterThan(readsAsFirstAccount)
    expect(runtime.updated).toEqual([])
  })

  it('expires pending reopen state past the invite grace window so old installs never auto-attach', async () => {
    const cedar = makeBot('bot-cedar', 'Cedar')
    publishBots([cedar], undefined, LOCAL_EXECUTION_HOST_ID)
    const runtime = setupRuntime([], [cedar])
    await refreshBotDiscord(LOCAL_EXECUTION_HOST_ID)

    render(<SettingsHost bots={[cedar]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
    await flush()
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!)
    await flush()

    // Advance past 10m invite TTL + 5m reopen grace.
    vi.advanceTimersByTime(16 * 60_000)
    runtime.setGuilds([makeGuild(GUILD_RIVER, 'River Guild', 500)])

    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()

    expect(runtime.updated).toEqual([])
    expect(readPendingDiscordInstall(LOCAL_EXECUTION_HOST_ID, cedar.id)).toBeNull()
  })

  it('does not auto-attach pre-existing account servers when copying before the fresh state read lands', async () => {
    const cedar = makeBot('bot-cedar', 'Cedar')
    publishBots([cedar], undefined, LOCAL_EXECUTION_HOST_ID)
    const legacy = makeGuild(GUILD_LEGACY, 'Legacy Guild', 100)
    const runtime = setupRuntime([legacy], [cedar])
    // Seed cached ready state with the pre-existing account server, then hold back the mount's fresh read.
    await refreshBotDiscord(LOCAL_EXECUTION_HOST_ID)
    const gate = Promise.withResolvers<void>()
    runtime.setStateGate(gate.promise)

    render(<SettingsHost bots={[cedar]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()

    // Click Copy while the fresh state read is still in flight.
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
    await flush()
    expect(readDiscordAwait(LOCAL_EXECUTION_HOST_ID)).toBe('checking')

    // Release the fresh state read; Legacy Guild must not be treated as newly approved.
    runtime.setStateGate(null)
    gate.resolve()
    await flush()

    expect(runtime.updated).toEqual([])
    expect(screen.queryByText('Cedar is in Discord')).toBeNull()
  })

  it('keeps the Add button working after saving an offered server fails', async () => {
    const cedar = makeBot('bot-cedar', 'Cedar')
    publishBots([cedar], undefined, LOCAL_EXECUTION_HOST_ID)
    const runtime = setupRuntime([], [cedar])
    await refreshBotDiscord(LOCAL_EXECUTION_HOST_ID)

    render(<SettingsHost bots={[cedar]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
    await flush()
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!)
    await flush()

    // Guild is installed while closed, cached state already reflects it on reopen, and updateBot fails once.
    const river = makeGuild(GUILD_RIVER, 'River Guild', 400)
    runtime.setGuilds([river])
    await refreshBotDiscord(LOCAL_EXECUTION_HOST_ID)
    runtime.setFailNextUpdate(true)

    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()

    addNewServer('River Guild')
    await flush()

    // Step 2 remains usable: the server and invite controls are populated instead of a dead dialog.
    expect(screen.queryByText('Cedar is in Discord')).toBeNull()
    expect(screen.getByText('River Guild')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy invite link' })).toBeTruthy()
    const addToDiscord = screen.getByRole('button', { name: 'Add to Discord' })
    expect(addToDiscord.hasAttribute('disabled')).toBe(false)

    // Clicking Add on the existing server row recovers and completes setup.
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await flush()
    expect(runtime.updated).toEqual(RIVER_ON_CEDAR)
    expect(screen.getByText('Cedar is in Discord')).toBeTruthy()
  })

  it('does not lock a stale cached baseline when a superseded mount refresh settles first', async () => {
    const cedar = makeBot('bot-cedar', 'Cedar')
    publishBots([cedar], undefined, LOCAL_EXECUTION_HOST_ID)
    const runtime = setupRuntime([], [cedar])
    // Cached state has no guilds; remotely, Legacy Guild is already installed.
    await refreshBotDiscord(LOCAL_EXECUTION_HOST_ID)
    const legacy = makeGuild(GUILD_LEGACY, 'Legacy Guild', 100)
    runtime.setGuilds([legacy])

    const mountGate = Promise.withResolvers<void>()
    const pollGate = Promise.withResolvers<void>()
    runtime.enqueueStateGate(mountGate.promise)
    runtime.enqueueStateGate(pollGate.promise)

    render(<SettingsHost bots={[cedar]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()

    // Copy starts a watch while mount refresh is still pending; focus triggers a newer refresh.
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
    await flush()
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await flush()

    // Older mount refresh resolves first (superseded, so host state is NOT published yet).
    mountGate.resolve()
    await flush()

    // Newer watch refresh now publishes Legacy Guild; it must land in baseline, not auto-attach.
    pollGate.resolve()
    await flush()

    expect(runtime.updated).toEqual([])
    expect(screen.queryByText('Cedar is in Discord')).toBeNull()
  })

  it('exposes existing-server Add recovery when a live regular-browser auto-attach fails', async () => {
    const cedar = makeBot('bot-cedar', 'Cedar')
    publishBots([cedar], undefined, LOCAL_EXECUTION_HOST_ID)
    const runtime = setupRuntime([], [cedar])
    await refreshBotDiscord(LOCAL_EXECUTION_HOST_ID)

    render(<SettingsHost bots={[cedar]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()

    // Open in regular browser -> enters waiting screen.
    fireEvent.click(screen.getByRole('button', { name: 'Add to Discord' }))
    await flush()
    expect(screen.getByText('Finish adding Orca to your server in Discord…')).toBeTruthy()

    // Approval arrives, but bots.update fails once.
    runtime.setGuilds([makeGuild(GUILD_HARBOR, 'Harbor Ops', 200)])
    runtime.setFailNextUpdate(true)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_100)
    })
    await flush()

    // Must leave waiting mode and show the newly installed server's Add button for recovery.
    expect(screen.queryByText('Finish adding Orca to your server in Discord…')).toBeNull()
    expect(screen.getByText('Harbor Ops')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await flush()

    expect(runtime.updated).toEqual([
      {
        botId: cedar.id,
        discordServers: [{ guildId: GUILD_HARBOR, guildName: 'Harbor Ops' }]
      }
    ])
    expect(screen.getByText('Cedar is in Discord')).toBeTruthy()
  })

  it('does not start an orphaned watch if the dialog closes before clipboard copy resolves', async () => {
    const cedar = makeBot('bot-cedar', 'Cedar')
    publishBots([cedar], undefined, LOCAL_EXECUTION_HOST_ID)
    const runtime = setupRuntime([], [cedar])
    await refreshBotDiscord(LOCAL_EXECUTION_HOST_ID)

    const clipGate = Promise.withResolvers<void>()
    runtime.setClipboardGate(clipGate.promise)

    render(<SettingsHost bots={[cedar]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!)
    await flush()

    runtime.setClipboardGate(null)
    clipGate.resolve()
    await flush()

    expect(readDiscordAwait(LOCAL_EXECUTION_HOST_ID)).toBeNull()
  })

  it('clears a superseded pending install when another bot copies before its fresh read lands', async () => {
    const cedar = makeBot('bot-cedar', 'Cedar')
    const birch = makeBot('bot-birch', 'Birch')
    publishBots([cedar, birch], undefined, LOCAL_EXECUTION_HOST_ID)
    const runtime = setupRuntime([], [cedar, birch])
    await refreshBotDiscord(LOCAL_EXECUTION_HOST_ID)

    render(<SettingsHost bots={[cedar, birch]} />)

    // Cedar records a pending install, then closes setup without approving.
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
    await flush()
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!)
    await flush()

    // Birch opens with a held fresh read and copies before its baseline is ready.
    const birchGate = Promise.withResolvers<void>()
    runtime.setStateGate(birchGate.promise)
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Birch' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
    await flush()
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!)
    await flush()

    // Birch's invite is approved; reopening Cedar must NOT attach Birch's new guild.
    runtime.setGuilds([makeGuild(GUILD_RIVER, 'River Guild', 400)])
    runtime.setStateGate(null)
    birchGate.resolve()
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()

    expect(runtime.updated).toEqual([])
    expect(screen.queryByText('Cedar is in Discord')).toBeNull()
  })

  it('offers only the newer server on reopen when the invite was copied before the fresh state read landed', async () => {
    const cedar = makeBot('bot-cedar', 'Cedar')
    publishBots([cedar], undefined, LOCAL_EXECUTION_HOST_ID)
    const legacy = makeGuild(GUILD_LEGACY, 'Legacy Guild', 100)
    const runtime = setupRuntime([], [cedar])
    // The cached state has no servers; Legacy Guild was connected elsewhere since.
    await refreshBotDiscord(LOCAL_EXECUTION_HOST_ID)
    runtime.setGuilds([legacy])
    const gate = Promise.withResolvers<void>()
    runtime.setStateGate(gate.promise)

    render(<SettingsHost bots={[cedar]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
    await flush()
    runtime.setStateGate(null)
    gate.resolve()
    await flush()
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!)
    await flush()

    runtime.setGuilds([legacy, makeGuild(GUILD_RIVER, 'River Guild', 400)])
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()

    expect(runtime.updated).toEqual([])
    expect(newServerNames()).toEqual(['River Guild'])
  })

  it('does not attach a cached server that Discord no longer has when setup reopens', async () => {
    const cedar = makeBot('bot-cedar', 'Cedar')
    publishBots([cedar], undefined, LOCAL_EXECUTION_HOST_ID)
    const runtime = setupRuntime([], [cedar])
    await refreshBotDiscord(LOCAL_EXECUTION_HOST_ID)

    render(<SettingsHost bots={[cedar]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
    await flush()
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!)
    await flush()

    // Another Discord surface caches River Guild, then Orca is removed from it.
    runtime.setGuilds([makeGuild(GUILD_RIVER, 'River Guild', 400)])
    await refreshBotDiscord(LOCAL_EXECUTION_HOST_ID)
    runtime.setGuilds([])

    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()

    expect(runtime.updated).toEqual([])
    expect(screen.queryByText('Cedar is in Discord')).toBeNull()

    // The invite is still pending, so a later approval is noticed without another click.
    runtime.setGuilds([makeGuild(GUILD_HARBOR, 'Harbor Ops', 500)])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_100)
    })
    await flush()
    expect(runtime.updated).toEqual([
      {
        botId: 'bot-cedar',
        discordServers: [{ guildId: GUILD_HARBOR, guildName: 'Harbor Ops' }]
      }
    ])
  })

  it('offers the new server when the invite is copied again before the reopen read lands', async () => {
    const cedar = makeBot('bot-cedar', 'Cedar')
    publishBots([cedar], undefined, LOCAL_EXECUTION_HOST_ID)
    const runtime = setupRuntime([], [cedar])
    await refreshBotDiscord(LOCAL_EXECUTION_HOST_ID)

    render(<SettingsHost bots={[cedar]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
    await flush()
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!)
    await flush()

    runtime.setGuilds([makeGuild(GUILD_RIVER, 'River Guild', 400)])
    const gate = Promise.withResolvers<void>()
    runtime.setStateGate(gate.promise)
    fireEvent.click(screen.getByRole('button', { name: 'Open Discord for Cedar' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
    await flush()
    runtime.setStateGate(null)
    gate.resolve()
    await flush()

    expect(runtime.updated).toEqual([])
    expect(newServerNames()).toEqual(['River Guild'])

    // A server that connects while setup stays open still attaches by itself.
    runtime.setGuilds([
      makeGuild(GUILD_RIVER, 'River Guild', 400),
      makeGuild(GUILD_HARBOR, 'Harbor Ops', 300)
    ])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_100)
    })
    await flush()
    expect(runtime.updated).toEqual([
      {
        botId: 'bot-cedar',
        discordServers: [{ guildId: GUILD_HARBOR, guildName: 'Harbor Ops' }]
      }
    ])
  })
})
