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
  let failNextUpdate = false
  let updateGate: Promise<void> | null = null
  let updateAttempts = 0
  const updated: { botId: string; discordServers: BotDiscordServer[] }[] = []
  let joinCalls = 0
  let stateCalls = 0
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
      writeClipboardText: vi.fn(async () => {})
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
    setFailNextUpdate: (fail: boolean) => {
      failNextUpdate = fail
    },
    setUpdateGate: (gate: Promise<void> | null) => {
      updateGate = gate
    },
    updated,
    getUpdateAttempts: () => updateAttempts,
    getJoinCalls: () => joinCalls,
    getStateCalls: () => stateCalls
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
})
