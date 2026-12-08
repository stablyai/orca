// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { publishBots, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { refreshBotDiscord } from '@/lib/bot-discord-state'
import { cancelConnectorConnect } from '@/lib/connector-connect-state'
import { BotSchema, type Bot } from '../../../../../shared/bot-types'
import type { ConnectorDiscordState } from '../../../../../shared/connector-bot-discord-contract'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { BotDiscordSetupFlow } from './BotDiscordSetupFlow'

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  openHostPage: vi.fn(() => 'system-browser' as const)
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.call }))
vi.mock('@/lib/bot-host-page', () => ({
  openBotHostPage: mocks.openHostPage,
  botHostHasPageBot: () => true
}))

const USER_1 = '200000000000000001'
const USER_2 = '200000000000000002'
const GUILD_1 = '100000000000000001'
const INVITE_URL = 'https://discord.com/oauth2/authorize?scope=bot&state=invite-1'

let hostCounter = 0
function nextHostId() {
  hostCounter += 1
  return toRuntimeExecutionHostId(`env_discord_setup_${hostCounter}`)
}

function makeRecord(hostId: ExecutionHostId, overrides: Partial<Bot> = {}): Bot {
  const parsed: Bot = BotSchema.parse({
    id: 'entry-1',
    name: 'Scout',
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'scout',
    folderWorkspaceId: 'ws-1',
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
  })
  return { ...stampBotHost(hostId, parsed), ...overrides }
}

function linkedState(
  accounts: ConnectorDiscordState['accounts'] = [
    { userId: USER_1, username: 'mchen', displayName: 'Maya Chen' }
  ]
): ConnectorDiscordState {
  return {
    allowed: true,
    canInstall: true,
    accounts,
    defaultBotId: null,
    guilds: []
  }
}

function renderFlow(record: Bot, onClose = vi.fn()) {
  const aside = { away: false, stepAside: vi.fn(), comeBack: vi.fn() }
  return render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <Dialog open>
          <DialogContent>
            <BotDiscordSetupFlow
              bot={record}
              title={`Add ${record.name} to Discord`}
              onClose={onClose}
              aside={aside}
            />
          </DialogContent>
        </Dialog>
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
}

function requireFooter(): HTMLElement {
  const footer = document.querySelector('[data-slot="dialog-footer"]')
  if (!(footer instanceof HTMLElement)) {
    throw new Error('Expected dialog footer element')
  }
  return footer
}

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
  mocks.call.mockReset()
  mocks.openHostPage.mockClear()
})

afterEach(() => {
  cleanup()
  publishBots([])
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
})

describe('Discord setup dialog', () => {
  it('renders no Back button on linked setup and shows Close with Add to Discord', async () => {
    const hostId = nextHostId()
    const record = makeRecord(hostId)
    mocks.call.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'bots.discord.state') {
        return { ok: true, value: linkedState() }
      }
      if (method === 'bots.discord.guilds') {
        return { ok: true, value: { guilds: [] } }
      }
      if (method === 'bots.discord.install') {
        return { ok: true, value: { authorizeUrl: INVITE_URL, expiresAt: 1_900_000_000_000 } }
      }
      return { ok: false, error: 'failed' }
    })

    const onClose = vi.fn()
    renderFlow(record, onClose)

    await screen.findByText(INVITE_URL)
    const inFooter = within(requireFooter())
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
    expect(inFooter.getByRole('button', { name: 'Add to Discord' })).toBeTruthy()

    const closeButton = inFooter.getByRole('button', { name: 'Close' })
    fireEvent.click(closeButton)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('shows @handle and Not you? in the header while keeping step 1 collapsed as done', async () => {
    const hostId = nextHostId()
    const record = makeRecord(hostId)
    mocks.call.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'bots.discord.state') {
        return { ok: true, value: linkedState() }
      }
      if (method === 'bots.discord.guilds') {
        return { ok: true, value: { guilds: [] } }
      }
      if (method === 'bots.discord.install') {
        return { ok: true, value: { authorizeUrl: INVITE_URL, expiresAt: 1_900_000_000_000 } }
      }
      return { ok: false, error: 'failed' }
    })

    renderFlow(record)

    await screen.findByText(INVITE_URL)
    expect(screen.getByText(/Signed in as @mchen/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Not you?' })).toBeTruthy()
    // Step 1 stays collapsed as done (no unlinked description, no duplicate @handle inside the step card).
    expect(screen.getByText('Link your Discord account')).toBeTruthy()
    expect(screen.queryByText(/This step is personal and cannot be shared/)).toBeNull()
    expect(screen.getAllByText(/@mchen/)).toHaveLength(1)

    // When multiple Discord accounts are linked, list them all and hide Not you?.
    cleanup()
    const multiHostId = nextHostId()
    const multiRecord = makeRecord(multiHostId)
    mocks.call.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'bots.discord.state') {
        return {
          ok: true,
          value: linkedState([
            { userId: USER_1, username: 'mchen', displayName: 'Maya Chen' },
            { userId: USER_2, username: 'alexr', displayName: 'Alex Rivera' }
          ])
        }
      }
      if (method === 'bots.discord.guilds') {
        return { ok: true, value: { guilds: [] } }
      }
      if (method === 'bots.discord.install') {
        return { ok: true, value: { authorizeUrl: INVITE_URL, expiresAt: 1_900_000_000_000 } }
      }
      return { ok: false, error: 'failed' }
    })
    renderFlow(multiRecord)
    await screen.findByText(INVITE_URL)
    expect(screen.getByText(/Signed in as @mchen and @alexr/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Not you?' })).toBeNull()
  })

  it('confirms sign-out when active on Discord, unlinks, restarts sign-in with switchAccount, and keeps the minted invite', async () => {
    const hostId = LOCAL_EXECUTION_HOST_ID
    const record = makeRecord(hostId, {
      discordServers: [{ guildId: GUILD_1, guildName: 'Northstar Labs' }]
    })
    publishBots([record])

    let state = linkedState()
    let resolveWait: ((value: unknown) => void) | null = null
    const asked: { method: string; params: unknown }[] = []

    mocks.call.mockImplementation(async (_target: unknown, method: string, params: unknown) => {
      asked.push({ method, params })
      if (method === 'bots.discord.state') {
        return { ok: true, value: state }
      }
      if (method === 'bots.discord.guilds') {
        return { ok: true, value: { guilds: [] } }
      }
      if (method === 'bots.discord.install') {
        return { ok: true, value: { authorizeUrl: INVITE_URL, expiresAt: 1_900_000_000_000 } }
      }
      if (method === 'bots.discord.unlink') {
        state = linkedState([])
        return { ok: true, value: undefined }
      }
      if (method === 'bots.connect.start') {
        return {
          ok: true,
          value: {
            tripId: '00000000-0000-4000-8000-000000000001',
            authorizeUrl: 'https://discord.com/oauth2/authorize?scope=identify&prompt=consent'
          }
        }
      }
      if (method === 'bots.connect.wait') {
        return await new Promise((resolve) => {
          resolveWait = resolve
        })
      }
      if (method === 'bots.connect.cancel') {
        return { cancelled: true }
      }
      return { ok: false, error: 'failed' }
    })

    await refreshBotDiscord(hostId)
    renderFlow(record)
    await screen.findByText(INVITE_URL)

    fireEvent.click(screen.getByRole('button', { name: 'Not you?' }))

    expect(await screen.findByText('Sign out of Discord as @mchen?')).toBeTruthy()
    expect(asked.some(({ method }) => method === 'bots.discord.unlink')).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))

    await waitFor(() =>
      expect(asked).toContainEqual({
        method: 'bots.discord.unlink',
        params: { userId: USER_1 }
      })
    )
    await waitFor(() =>
      expect(asked).toContainEqual({
        method: 'bots.connect.start',
        params: { source: 'discord', switchAccount: true }
      })
    )

    // Finish linking a different Discord account: the already-minted invite stays kept (no second install call).
    state = linkedState([{ userId: USER_2, username: 'alexr', displayName: 'Alex Rivera' }])
    await act(async () => {
      resolveWait?.({
        state: 'done',
        result: { ok: true, value: { source: 'discord', userId: USER_2 } }
      })
    })

    await screen.findByText(/Signed in as @alexr/)
    expect(screen.getByText(INVITE_URL)).toBeTruthy()
    expect(asked.filter(({ method }) => method === 'bots.discord.install')).toHaveLength(1)

    cancelConnectorConnect(hostId, 'discord')
    state = linkedState([])
    await refreshBotDiscord(hostId)
  })

  it('keeps a fresh, unlinked setup on step 1 without Signed in as, Not you?, or Back', async () => {
    const hostId = nextHostId()
    const record = makeRecord(hostId)
    mocks.call.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'bots.discord.state') {
        return { ok: true, value: linkedState([]) }
      }
      return { ok: false, error: 'failed' }
    })

    renderFlow(record)

    await screen.findByRole('button', { name: 'Link Discord' })
    const inFooter = within(requireFooter())
    expect(screen.getByText('Connect Discord')).toBeTruthy()
    expect(screen.getByText('Link your Discord account')).toBeTruthy()
    expect(screen.getByText(/This step is personal and cannot be shared/)).toBeTruthy()
    expect(inFooter.getByRole('button', { name: 'Close' })).toBeTruthy()
    expect(inFooter.getByRole('button', { name: 'Link Discord' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Not you?' })).toBeNull()
    expect(screen.queryByText(/Signed in as/)).toBeNull()
  })
})
