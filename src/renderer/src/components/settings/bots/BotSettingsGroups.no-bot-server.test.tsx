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
import { BotAccountGroup, BotComputerGroup } from './BotSettingsGroups'

const SERVER: ExecutionHostId = 'runtime:g16'
const LOCAL: ExecutionHostId = 'local'
const SERVER_BOTS: Bot[] = []
const unknownMethods = new Set<string>()

// The paired server and this computer, as their runtimes answer.
const answers: Record<string, (target: unknown) => unknown> = {
  'bots.list': (target) => ({
    bots: isServer(target) ? SERVER_BOTS : [botOn(LOCAL, 'local-bot', { slack: SLACK })],
    threadReplies: true
  }),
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
    accounts: [],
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
    if (!answer) {
      unknownMethods.add(method)
      return new Promise(() => {})
    }
    return answer(target)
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
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function showServer(): Promise<void> {
  publishBots(SERVER_BOTS, { threadReplies: true, webhooks: undefined }, SERVER)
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
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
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

  it('with a bot, offers the sign-ins and no line', async () => {
    SERVER_BOTS.push(botOn(SERVER, 'server-bot'))
    await showServer()
    expect(container.textContent).not.toContain(LINE)
    const labels = buttonLabels()
    expect(labels).toContain('Connect Google')
    expect(labels).toContain('Finish setup')
    // Slack, Linear, and both GitHub users.
    expect(count('Reconnect', labels)).toBe(4)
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
