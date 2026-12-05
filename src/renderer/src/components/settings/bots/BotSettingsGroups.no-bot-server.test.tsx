// @vitest-environment happy-dom
// A paired server's sign-in pages open only in one of its bots' workspaces, so with none Settings
// says to create one there instead of offering buttons that can only fail.

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { refreshBotHost } from '@/lib/bot-catalog'
import { BotAccountGroup, BotComputerGroup } from './BotSettingsGroups'

const SERVER: ExecutionHostId = 'runtime:g16'
const LOCAL: ExecutionHostId = 'local'
const SERVER_BOTS: Bot[] = []
const GOOGLE_ACCOUNTS: unknown[] = []
// Holds the server's list read until a test lets it answer.
let serverListed: Promise<void> = Promise.resolve()

// The paired server and this computer, as their runtimes answer.
const answers: Record<string, (target: unknown) => unknown> = {
  'bots.list': async (target) => {
    if (isServer(target)) {
      await serverListed
    }
    return {
      bots: isServer(target) ? SERVER_BOTS : [botOn(LOCAL, 'local-bot', { slack: SLACK })],
      threadReplies: true
    }
  },
  'bots.linear.state': () => ({
    ok: true,
    value: {
      installUrl: 'https://linear.app/oauth/install',
      workspaces: [
        {
          workspaceId: 'lin-1',
          name: 'Acme Engineering',
          urlKey: 'acme',
          installed: true,
          userId: 'u1',
          userName: 'Alex Kim',
          defaultBotId: null
        }
      ]
    }
  }),
  'bots.github.state': () => ({
    ok: true,
    value: {
      accounts: [
        { userId: 'gh-1', login: 'alexkim', defaultBotId: null, installations: [] },
        { userId: 'gh-2', login: 'acme-release', defaultBotId: null, installations: [7] }
      ],
      account: null,
      defaultBotId: null,
      installations: [{ installationId: 7, accountLogin: 'acme', repositories: null }],
      installUrl: 'https://github.com/apps/orca/installations/new'
    }
  }),
  'google.status': () => ({
    client: { projectId: 'acme-google', clientId: 'id.apps.googleusercontent.com' },
    accounts: GOOGLE_ACCOUNTS,
    bots: [],
    defaultAccount: null
  })
}

const SLACK = { appId: 'A1', teamId: 'T04ACME9K' }

function isServer(target: unknown): boolean {
  return (
    typeof target === 'object' &&
    target !== null &&
    'kind' in target &&
    target.kind === 'environment'
  )
}

vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runtimeEnvironmentSupportsCapability: () => true
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn(async (target: unknown, method: string) => {
    const answer = answers[method]
    // Reads this test doesn't answer stay pending, as a slow host's would.
    return answer ? answer(target) : new Promise(() => {})
  })
}))

function botOn(hostId: ExecutionHostId, id: string, links: Partial<Bot> = {}): Bot {
  // The host stamps each listed bot with itself.
  return stampBotHost(hostId, {
    id,
    name: id,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1,
    ...links
  })
}

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  setBotHostListing({
    hosts: [
      { hostId: LOCAL, state: 'live' },
      { hostId: SERVER, state: 'live' }
    ],
    updateNeeded: []
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  SERVER_BOTS.length = 0
  GOOGLE_ACCOUNTS.length = 0
  serverListed = Promise.resolve()
  // The server's kept list is emptied, then it comes back unread, as in a fresh session.
  publishBots([], { threadReplies: true, webhooks: undefined }, SERVER)
  setBotHostListing({ hosts: [], updateNeeded: [] })
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const settle = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

/** The server's bots change as its host's list read says, with Settings open. */
async function serverBotsBecome(bots: Bot[]): Promise<void> {
  SERVER_BOTS.splice(0, SERVER_BOTS.length, ...bots)
  await act(async () => {
    publishBots(SERVER_BOTS, { threadReplies: true, webhooks: undefined }, SERVER)
  })
  await settle()
}

async function showServer({ listed = true } = {}): Promise<void> {
  if (listed) {
    publishBots(SERVER_BOTS, { threadReplies: true, webhooks: undefined }, SERVER)
  }
  publishBots(
    [botOn(LOCAL, 'local-bot', { slack: SLACK })],
    { threadReplies: true, webhooks: undefined },
    LOCAL
  )
  await act(async () => {
    root.render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotComputerGroup
            computer={{ hostId: SERVER, name: 'g16', local: false, state: 'live' }}
          />
          <BotAccountGroup
            account={{
              email: 'ops@acme.dev',
              hostId: SERVER,
              hostName: 'g16',
              computers: ['g16'],
              hostIds: [SERVER, LOCAL],
              own: false
            }}
          />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
  })
  // Each connector's state lands a tick after its read.
  await settle()
}

const LINE = 'Create a bot on g16 to connect this.'
const buttonLabels = (): string[] =>
  [...container.querySelectorAll('button')].map((button) => button.textContent?.trim() ?? '')
const count = (text: string, labels: string[]): number =>
  labels.filter((label) => label === text).length

describe('Settings › Bots for a paired server', () => {
  it('with no bot, says once to create one there and offers no sign-in that would fail', async () => {
    await showServer()
    expect(container.textContent?.split(LINE).length).toBe(2)
    const labels = buttonLabels()
    expect(labels).not.toContain('Connect Google')
    expect(labels).not.toContain('Finish setup')
    expect(labels).not.toContain('Reconnect')
    // What needs no page stays.
    expect(count('Unlink', labels)).toBe(3)
    expect(labels).toContain('Forget')
  })

  it('follows the server’s bots live: buttons once it has one, the line again once it has none', async () => {
    await showServer()
    expect(container.textContent).toContain(LINE)

    await serverBotsBecome([botOn(SERVER, 'server-bot')])
    expect(container.textContent).not.toContain(LINE)
    let labels = buttonLabels()
    expect(labels).toContain('Connect Google')
    expect(labels).toContain('Finish setup')
    // Slack, Linear, and both GitHub users.
    expect(count('Reconnect', labels)).toBe(4)

    await serverBotsBecome([])
    expect(container.textContent?.split(LINE).length).toBe(2)
    labels = buttonLabels()
    expect(labels).not.toContain('Connect Google')
    expect(labels).not.toContain('Finish setup')
    expect(labels).not.toContain('Reconnect')
  })

  it('with no bot, a Google account Google signed out offers no Reconnect', async () => {
    GOOGLE_ACCOUNTS.push({
      email: 'alex@acme.dev',
      status: 'reconnect',
      services: [],
      connectedAt: 1
    })
    await showServer()
    expect(container.textContent).toContain('alex@acme.dev')
    expect(buttonLabels()).not.toContain('Reconnect')

    await serverBotsBecome([botOn(SERVER, 'server-bot')])
    // Slack, Linear, both GitHub users, and the Google account.
    expect(count('Reconnect', buttonLabels())).toBe(5)
  })

  it('says nothing about a missing bot until the server’s list has answered', async () => {
    let answer = (): void => {}
    serverListed = new Promise((resolve) => {
      answer = resolve
    })
    await showServer({ listed: false })
    // The server's list read, as the catalog sends it when the server comes up.
    const read = refreshBotHost(SERVER)
    expect(container.textContent).not.toContain(LINE)
    expect(buttonLabels()).not.toContain('Connect Google')

    await act(async () => {
      answer()
      await read
    })
    expect(container.textContent).toContain(LINE)
  })

  it('with a bot whose workspace can’t be reached, still says to reconnect the server', async () => {
    SERVER_BOTS.push(botOn(SERVER, 'server-bot'))
    const error = vi.spyOn(toast, 'error').mockImplementation(() => 0)
    await showServer()
    act(() =>
      [...container.querySelectorAll('button')]
        .find((button) => button.textContent?.trim() === 'Finish setup')!
        .click()
    )
    expect(error).toHaveBeenCalledWith(
      'Can’t reach g16 to open this page in its browser. Reconnect g16, then try again.'
    )
  })
})
