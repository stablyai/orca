// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { PairedServerListItem } from '../../../../shared/rpc-contract/paired-server-asks-params'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import type {
  NativeChatBotChatRoom,
  NativeChatBotMentionTarget
} from '../native-chat/native-chat-room-context'

const rpcCalls = vi.hoisted(() =>
  vi.fn(async (_target: RuntimeClientTarget, _method: string): Promise<unknown> => ({}))
)

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpcCalls }))

import { useBotChatComposerRoom } from './use-bot-chat-composer-room'
import { useBotMentionTargets } from './use-bot-mention-targets'
import { requestPairedServerHost } from './use-paired-server-client-mentions'

const DESKTOP_ENV_A = 'desktop-env-a'
const DESKTOP_ENV_B = 'desktop-env-b'
const DESKTOP_ENV_C = 'desktop-env-c'
const SERVER_A_ENV_FOR_B = 'srv-a-env-b'

const HOST_A: ExecutionHostId = toRuntimeExecutionHostId(DESKTOP_ENV_A)
const HOST_B: ExecutionHostId = toRuntimeExecutionHostId(DESKTOP_ENV_B)
const HOST_C: ExecutionHostId = toRuntimeExecutionHostId(DESKTOP_ENV_C)

const INSTALL_DESKTOP = 'inst-desktop'
const INSTALL_A = 'inst-server-a'
const INSTALL_B = 'inst-server-b'
const INSTALL_C = 'inst-server-c'

const makeServer = (
  environmentId: string,
  serverKey: string | null,
  supported: boolean | null = true
): PairedServerListItem => ({
  environmentId,
  serverName: environmentId,
  serverKey,
  access: null,
  supported
})

const makeBot = (overrides: Partial<Bot> & Pick<Bot, 'id' | 'name' | 'hostId'>): Bot => ({
  folder: overrides.id,
  folderWorkspaceId: `fw-${overrides.id}`,
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: `chat-${overrides.id}`,
  createdAt: 1,
  updatedAt: 1,
  ...overrides
})

type HostFixture = {
  hostId: ExecutionHostId
  state?: 'live' | 'offline'
  installationId: string
  servers: readonly PairedServerListItem[]
  bots: readonly Bot[]
}

type CapturedState = {
  room: NativeChatBotChatRoom | undefined
  resolveTarget:
    | ((
        id: string,
        server?: string,
        client?: string
      ) => NativeChatBotMentionTarget | null | undefined)
    | null
}

function Harness({
  hostId,
  captured
}: {
  hostId: ExecutionHostId
  captured: CapturedState
}): React.JSX.Element {
  const room = useBotChatComposerRoom('ws-chat', hostId)
  const resolveTarget = useBotMentionTargets(hostId)
  captured.room = room
  captured.resolveTarget = resolveTarget
  return (
    <div>
      {room?.mentions.map((mention) => (
        <div key={mention.key ?? mention.name} data-mention-key={mention.key ?? mention.name}>
          {mention.host}
        </div>
      ))}
    </div>
  )
}

describe('useBotChatComposerRoom and useBotMentionTargets outbound paired-server bots', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  let captured: CapturedState

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    captured = { room: undefined, resolveTarget: null }
    rpcCalls.mockReset()
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const setupHosts = async (fixtures: readonly HostFixture[]): Promise<void> => {
    const byHost = new Map<ExecutionHostId, HostFixture>(
      fixtures.map((fixture) => [fixture.hostId, fixture])
    )
    rpcCalls.mockImplementation(async (target, method) => {
      const fixture = byHost.get(getRuntimeTargetHostId(target))
      if (method === 'status.get') {
        return { hostDescriptor: { installationId: fixture?.installationId ?? '' } }
      }
      if (method === 'pairedServerAsks.servers') {
        return { servers: fixture?.servers ?? [] }
      }
      if (method === 'bots.list') {
        return { bots: fixture?.bots ?? [], threadReplies: true }
      }
      return method === 'bots.roster' ? { bots: [] } : {}
    })
    setBotHostListing(
      {
        hosts: fixtures.map((f) => ({ hostId: f.hostId, state: f.state ?? 'live' })),
        updateNeeded: []
      },
      undefined,
      true
    )
    for (const f of fixtures) {
      publishBots(f.bots, { threadReplies: true, webhooks: undefined }, f.hostId)
      if ((f.state ?? 'live') === 'live') {
        requestPairedServerHost(f.hostId, true)
      }
    }
    await act(async () => {
      await Promise.resolve()
    })
  }

  const renderForHost = (hostId: ExecutionHostId): void => {
    act(() => root.render(<Harness hostId={hostId} captured={captured} />))
  }

  const botLocal = makeBot({ id: 'bot-local', name: 'LocalBot', hostId: LOCAL_EXECUTION_HOST_ID })
  const botA = makeBot({ id: 'bot-a', name: 'BotA', hostId: HOST_A })
  const botB = makeBot({ id: 'bot-b', name: 'BotB', hostId: HOST_B })
  const botBPaused = makeBot({ id: 'bot-b-paused', name: 'PausedB', hostId: HOST_B, paused: true })
  const botC = makeBot({ id: 'bot-c', name: 'BotC', hostId: HOST_C })

  it('lists Server B bots in Server A @ menu for one-way Server A -> Server B, emits Server A env id, and resolves live/paused/missing targets', async () => {
    await setupHosts([
      {
        hostId: LOCAL_EXECUTION_HOST_ID,
        installationId: INSTALL_DESKTOP,
        servers: [
          makeServer(DESKTOP_ENV_A, 'key-a', true),
          makeServer(DESKTOP_ENV_B, 'key-b', null)
        ],
        bots: [botLocal]
      },
      {
        hostId: HOST_A,
        installationId: INSTALL_A,
        servers: [makeServer(SERVER_A_ENV_FOR_B, 'key-b', null)],
        bots: [botA]
      },
      { hostId: HOST_B, installationId: INSTALL_B, servers: [], bots: [botB, botBPaused] }
    ])

    renderForHost(HOST_A)
    await vi.waitFor(() => {
      expect(captured.room?.mentions.map((m) => m.name)).toEqual([
        'BotA',
        'LocalBot',
        'BotB',
        'PausedB'
      ])
    })

    const botBKey = botRefKey(botB)
    const botBMention = captured.room?.mentions.find((m) => m.key === botBKey)
    expect(botBMention?.host).toBeDefined()
    expect(botBMention?.dimmed).toBeUndefined()
    expect(container.querySelector(`[data-mention-key="${botBKey}"]`)?.textContent).toContain(
      DESKTOP_ENV_B
    )
    // Token carries Server A's own environmentId for Server B, never Desktop's environmentId.
    expect(captured.room?.token?.(botBKey)).toBe(`[Bot: BotB](bot:bot-b@${SERVER_A_ENV_FOR_B})`)

    const liveTarget = captured.resolveTarget?.('bot-b', SERVER_A_ENV_FOR_B)
    expect(liveTarget?.name).toBe('BotB')
    expect(liveTarget?.paused).toBe(false)
    const pausedTarget = captured.resolveTarget?.('bot-b-paused', SERVER_A_ENV_FOR_B)
    expect(pausedTarget?.name).toBe('PausedB')
    expect(pausedTarget?.paused).toBe(true)
    expect(captured.resolveTarget?.('bot-deleted', SERVER_A_ENV_FOR_B)).toBeNull()
  })

  it('deduplicates bidirectional Server A <-> Server B, prefers outbound @<envId> over @client:<inst>, and resolves both tokens', async () => {
    await setupHosts([
      {
        hostId: LOCAL_EXECUTION_HOST_ID,
        installationId: INSTALL_DESKTOP,
        servers: [
          makeServer(DESKTOP_ENV_A, 'key-a', true),
          makeServer(DESKTOP_ENV_B, 'key-b', true)
        ],
        bots: [botLocal]
      },
      {
        hostId: HOST_A,
        installationId: INSTALL_A,
        servers: [makeServer(SERVER_A_ENV_FOR_B, 'key-b', true)],
        bots: [botA]
      },
      {
        hostId: HOST_B,
        installationId: INSTALL_B,
        servers: [makeServer('srv-b-env-a', 'key-a', true)],
        bots: [botB]
      }
    ])

    renderForHost(HOST_A)
    await vi.waitFor(() => {
      expect(captured.room?.mentions.map((m) => m.name)).toEqual(['BotA', 'LocalBot', 'BotB'])
    })

    const botBKey = botRefKey(botB)
    expect(captured.room?.mentions.filter((m) => m.key === botBKey)).toHaveLength(1)
    expect(captured.room?.token?.(botBKey)).toBe(`[Bot: BotB](bot:bot-b@${SERVER_A_ENV_FOR_B})`)
    expect(captured.resolveTarget?.('bot-b', SERVER_A_ENV_FOR_B)?.name).toBe('BotB')
    expect(captured.resolveTarget?.('bot-b', undefined, INSTALL_B)?.name).toBe('BotB')
  })

  it('keeps inbound-only Desktop bots listed on Server A with @client:<inst> token', async () => {
    await setupHosts([
      {
        hostId: LOCAL_EXECUTION_HOST_ID,
        installationId: INSTALL_DESKTOP,
        servers: [makeServer(DESKTOP_ENV_A, 'key-a', true)],
        bots: [botLocal]
      },
      { hostId: HOST_A, installationId: INSTALL_A, servers: [], bots: [botA] }
    ])

    renderForHost(HOST_A)
    await vi.waitFor(() => {
      expect(captured.room?.mentions.map((m) => m.name)).toEqual(['BotA', 'LocalBot'])
    })
    expect(captured.room?.token?.(botRefKey(botLocal))).toBe(
      `[Bot: LocalBot](bot:bot-local@client:${INSTALL_DESKTOP})`
    )
    expect(captured.resolveTarget?.('bot-local', undefined, INSTALL_DESKTOP)?.name).toBe('LocalBot')
  })

  it('lists cached bots of an offline outbound Server B dimmed with offline badge and emits @<serverAEnvId>', async () => {
    await setupHosts([
      {
        hostId: LOCAL_EXECUTION_HOST_ID,
        installationId: INSTALL_DESKTOP,
        servers: [
          makeServer(DESKTOP_ENV_A, 'key-a', true),
          makeServer(DESKTOP_ENV_B, 'key-b', null)
        ],
        bots: []
      },
      {
        hostId: HOST_A,
        installationId: INSTALL_A,
        servers: [makeServer(SERVER_A_ENV_FOR_B, 'key-b', null)],
        bots: [botA]
      },
      { hostId: HOST_B, state: 'offline', installationId: INSTALL_B, servers: [], bots: [botB] }
    ])

    renderForHost(HOST_A)
    await vi.waitFor(() => {
      expect(captured.room?.mentions.map((m) => m.name)).toEqual(['BotA', 'BotB'])
    })

    const botBKey = botRefKey(botB)
    expect(captured.room?.mentions.find((m) => m.key === botBKey)?.dimmed).toBe(true)
    const badgeEl = container.querySelector(`[data-mention-key="${botBKey}"] [title]`)
    expect(badgeEl?.getAttribute('title')).toContain('offline')
    expect(captured.room?.token?.(botBKey)).toBe(`[Bot: BotB](bot:bot-b@${SERVER_A_ENV_FOR_B})`)
  })

  it('omits Server C when Desktop is paired to it but Server A is not, and returns undefined for unknown server tokens', async () => {
    await setupHosts([
      {
        hostId: LOCAL_EXECUTION_HOST_ID,
        installationId: INSTALL_DESKTOP,
        servers: [
          makeServer(DESKTOP_ENV_A, 'key-a', true),
          makeServer(DESKTOP_ENV_C, 'key-c', true)
        ],
        bots: []
      },
      { hostId: HOST_A, installationId: INSTALL_A, servers: [], bots: [botA] },
      { hostId: HOST_C, installationId: INSTALL_C, servers: [], bots: [botC] }
    ])

    renderForHost(HOST_A)
    await vi.waitFor(() => {
      expect(captured.room?.mentions.map((m) => m.name)).toEqual(['BotA'])
    })
    expect(captured.resolveTarget?.('bot-c', 'unknown-server-env')).toBeUndefined()
    expect(captured.resolveTarget?.('bot-c', DESKTOP_ENV_C)).toBeUndefined()
  })

  it('preserves local Desktop chat behavior using Desktop environmentId and botMentionServerHost', async () => {
    await setupHosts([
      {
        hostId: LOCAL_EXECUTION_HOST_ID,
        installationId: INSTALL_DESKTOP,
        servers: [makeServer(DESKTOP_ENV_B, 'key-b', true)],
        bots: [botLocal]
      },
      { hostId: HOST_B, installationId: INSTALL_B, servers: [], bots: [botB] }
    ])

    renderForHost(LOCAL_EXECUTION_HOST_ID)
    await vi.waitFor(() => {
      expect(captured.room?.mentions.map((m) => m.name)).toEqual(['LocalBot', 'BotB'])
    })
    expect(captured.room?.token?.(botRefKey(botB))).toBe(`[Bot: BotB](bot:bot-b@${DESKTOP_ENV_B})`)
    expect(captured.resolveTarget?.('bot-b', DESKTOP_ENV_B)?.name).toBe('BotB')
  })
})
