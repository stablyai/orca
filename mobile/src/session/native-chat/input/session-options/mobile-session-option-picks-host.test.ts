// A phone picking a model in a bot's chat or a regular chat, over the real app-to-page bridge,
// encrypted mobile WebSocket, and desktop RPC server with its real settings.mutateNativeChatSessionOptions handler.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

const storage = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => void storage.set(key, value))
  }
}))

import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment
} from '@orca/test-host/shared/app-lifecycle/app-environment'
import type { Bot } from '@orca/test-host/shared/bot-types'
import { parsePairingCode } from '@orca/test-host/shared/remote-runtime/pairing/pairing'
import type { GlobalSettings } from '@orca/test-host/shared/settings/global-settings-types'
import type { StructuredAgentSessionHost } from '@orca/test-host/main/native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '@orca/test-host/main/native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeStore } from '@orca/test-host/main/runtime/construction/runtime-store-contract'
import { OrcaRuntimeService } from '@orca/test-host/main/runtime/orca-runtime'
import { CLIENT_UI_METHODS } from '@orca/test-host/main/runtime/rpc/methods/client-state/client-ui'
import { RUNTIME_CLIENT_CAPABILITY_METHODS } from '@orca/test-host/main/runtime/rpc/methods/client-events/runtime-client-capabilities'
import { STATUS_METHODS } from '@orca/test-host/main/runtime/rpc/methods/host-management/status'
import { OrcaRuntimeRpcServer } from '@orca/test-host/main/runtime/rpc/server/runtime-rpc'
import {
  createBridgePortPair,
  disposeBridgePortPair
} from '@orca/test-mobile/mobile-web-shell/bridge/test-support/bridge-port-pair-test-harness'
import { persistMobileStructuredOptionPicks } from '@orca/test-mobile/session/native-chat/input/session-options/mobile-native-chat-session-option-persistence'
import { useMobileStructuredSelectionController } from '@orca/test-mobile/session/native-chat/input/session-options/use-mobile-structured-selection-controller'
import { createStableLogicalRpcClient } from '@orca/test-mobile/transport/connection/stable-logical-rpc-client'
import { connect } from '@orca/test-mobile/transport/rpc/direct-rpc-connect'
import type { RpcClient } from '@orca/test-mobile/transport/rpc/rpc-client-contract'
import type { RpcResponse } from '@orca/test-mobile/transport/rpc/rpc-wire-types'

const BOT_HOME_WORKSPACE_ID = 'bot-home-1'
const BOT_SESSION_ID = 'bot-session-1'
const REGULAR_SESSION_ID = 'regular-session-1'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

function makeBot(model: string): Bot {
  return {
    id: 'bot-1',
    name: 'Helper',
    hostId: 'local',
    folder: 'helper',
    folderWorkspaceId: BOT_HOME_WORKSPACE_ID,
    agent: 'claude',
    avatar: null,
    paused: false,
    launch: { model },
    notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: BOT_SESSION_ID,
    createdAt: 1,
    updatedAt: 1
  }
}

async function startDesktop(initial: { globalModel: string; botModel: string }) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-phone-option-picks-'))
  const previousUserDataDir = process.env.ORCA_USER_DATA_DIR
  const previousAppEnv = hasAppEnvironment() ? getAppEnvironment() : null
  process.env.ORCA_USER_DATA_DIR = userDataPath
  setAppEnvironment({
    getPath: (name) => (name === 'userData' ? userDataPath : join(userDataPath, name)),
    getAppPath: () => userDataPath,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })

  let settings: Partial<GlobalSettings> = {
    botsEnabled: true,
    nativeChatSessionOptions: {
      claude: { model: initial.globalModel }
    }
  }
  const bots = new Map<string, Bot>([['bot-1', makeBot(initial.botModel)]])

  const store: Partial<RuntimeStore> = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settings.mutateNativeChatSessionOptions only reads botsEnabled and nativeChatSessionOptions.
    getSettings: () => settings as GlobalSettings,
    updateSettings: (updates) => {
      settings = { ...settings, ...updates }
    },
    getBots: () => [...bots.values()],
    saveBot: (bot) => {
      bots.set(bot.id, bot)
    },
    removeBot: (bot) => bots.delete(bot.id),
    getProjectGroups: () => [],
    createProjectGroup: () => {
      throw new Error('unexpected createProjectGroup')
    },
    getFolderWorkspaces: () => [],
    updateFolderWorkspace: () => null
  }

  const conversations = new Map<string, { location: { workspaceId: string } }>([
    [BOT_SESSION_ID, { location: { workspaceId: `folder:${BOT_HOME_WORKSPACE_ID}` } }],
    [REGULAR_SESSION_ID, { location: { workspaceId: 'repo::/work/regular' } }]
  ])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botOfSession only reads deps.store.getConversation(sessionId)?.location.workspaceId; subscribeStatus satisfies BotItemUsageLimitWaits.
  setStructuredAgentSessionHost({
    subscribeStatus: () => () => {},
    deps: {
      store: {
        getConversation: (id: string) => conversations.get(id)
      }
    }
  } as unknown as StructuredAgentSessionHost)

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: OrcaRuntimeService only reads settings and bots from store during settings.mutateNativeChatSessionOptions.
  const runtime = new OrcaRuntimeService(store as RuntimeStore)
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: [...STATUS_METHODS, ...RUNTIME_CLIENT_CAPABILITY_METHODS, ...CLIENT_UI_METHODS]
  })
  await server.start()
  cleanups.push(async () => {
    setStructuredAgentSessionHost(null)
    await server.stop().catch(() => {})
    if (previousAppEnv) {
      setAppEnvironment(previousAppEnv)
    }
    if (previousUserDataDir === undefined) {
      delete process.env.ORCA_USER_DATA_DIR
    } else {
      process.env.ORCA_USER_DATA_DIR = previousUserDataDir
    }
    rmSync(userDataPath, { recursive: true, force: true })
  })
  const offer = server.createPairingOffer({ address: '127.0.0.1', scope: 'mobile', name: 'Phone' })
  if (!offer.available) {
    throw new Error('pairing unavailable')
  }
  return {
    offer: parsePairingCode(offer.pairingUrl)!,
    readGlobalModel: () => settings.nativeChatSessionOptions?.claude?.model,
    readBotModel: () => bots.get('bot-1')?.launch?.model
  }
}

async function connectApp(offer: NonNullable<ReturnType<typeof parsePairingCode>>) {
  const session = connect(offer.endpoint, offer.deviceToken, offer.publicKeyB64)
  const app: RpcClient = createStableLogicalRpcClient(session, 'lan')
  cleanups.push(() => {
    app.close()
  })
  await vi.waitFor(() => expect(app.getState()).toBe('connected'), { timeout: 20_000 })
  return app
}

type SendRequest = RpcClient['sendRequest']

function appClientWith(app: RpcClient, sendRequest: (send: SendRequest) => SendRequest): RpcClient {
  return { ...app, sendRequest: sendRequest((...args) => app.sendRequest(...args)) }
}

async function openPage(app: RpcClient): Promise<RpcClient> {
  const pair = createBridgePortPair({ rpc: app })
  cleanups.push(() => disposeBridgePortPair(pair))
  await pair.flush()
  return pair.client
}

function mountSelectionController(args: { client: RpcClient; sessionId: string }) {
  const mounted: ReturnType<typeof useMobileStructuredSelectionController>[] = []
  function Harness() {
    mounted.push(
      useMobileStructuredSelectionController({
        agent: 'claude',
        client: args.client,
        sessionId: args.sessionId,
        onRevalidate: () => {}
      })
    )
    return null
  }
  let renderer!: ReturnType<typeof create>
  act(() => {
    renderer = create(createElement(Harness))
  })
  cleanups.push(() => {
    act(() => {
      renderer.unmount()
    })
  })
  const current = mounted.at(-1)
  if (!current) {
    throw new Error('selection controller did not mount')
  }
  return current.controller
}

// Each test starts a real desktop RPC server and pairs a phone over an encrypted WebSocket.
describe('phone structured option picks over real RPC', { timeout: 60_000 }, () => {
  it('keeps a model picked in a bot chat on that bot and leaves the global last pick alone', async () => {
    const desktop = await startDesktop({
      globalModel: 'claude-opus-4-6',
      botModel: 'claude-sonnet-4-6'
    })
    const app = await connectApp(desktop.offer)
    const sentParams: unknown[] = []
    const page = await openPage(
      appClientWith(app, (send) => (method, params, options) => {
        if (method === 'settings.mutateNativeChatSessionOptions') {
          sentParams.push(params)
        }
        return send(method, params, options)
      })
    )

    const controller = mountSelectionController({ client: page, sessionId: BOT_SESSION_ID })
    act(() => {
      const op = controller.issue('model', 'claude-haiku-4-5', 'claude-haiku-4-5')
      controller.settle(op, { kind: 'accepted', options: { model: 'claude-haiku-4-5' } })
    })

    await vi.waitFor(() => expect(desktop.readBotModel()).toBe('claude-haiku-4-5'), {
      timeout: 10_000
    })
    expect(desktop.readGlobalModel()).toBe('claude-opus-4-6')
    expect(sentParams).toEqual([
      {
        type: 'apply-picks',
        agent: 'claude',
        picks: [{ modelId: 'claude-haiku-4-5', optionId: 'model', value: 'claude-haiku-4-5' }],
        sessionId: BOT_SESSION_ID
      }
    ])
  })

  it('still updates the global last pick for a regular chat on the phone', async () => {
    const desktop = await startDesktop({
      globalModel: 'claude-opus-4-6',
      botModel: 'claude-sonnet-4-6'
    })
    const app = await connectApp(desktop.offer)
    const sentParams: unknown[] = []
    const page = await openPage(
      appClientWith(app, (send) => (method, params, options) => {
        if (method === 'settings.mutateNativeChatSessionOptions') {
          sentParams.push(params)
        }
        return send(method, params, options)
      })
    )

    const controller = mountSelectionController({ client: page, sessionId: REGULAR_SESSION_ID })
    act(() => {
      const op = controller.issue('model', 'claude-haiku-4-5', 'claude-haiku-4-5')
      controller.settle(op, { kind: 'accepted', options: { model: 'claude-haiku-4-5' } })
    })

    await vi.waitFor(() => expect(desktop.readGlobalModel()).toBe('claude-haiku-4-5'), {
      timeout: 10_000
    })
    expect(desktop.readBotModel()).toBe('claude-sonnet-4-6')
    expect(sentParams).toEqual([
      {
        type: 'apply-picks',
        agent: 'claude',
        picks: [{ modelId: 'claude-haiku-4-5', optionId: 'model', value: 'claude-haiku-4-5' }],
        sessionId: REGULAR_SESSION_ID
      }
    ])
  })

  it('retries once without sessionId when an older desktop rejects sessionId with invalid_argument', async () => {
    const desktop = await startDesktop({
      globalModel: 'claude-opus-4-6',
      botModel: 'claude-sonnet-4-6'
    })
    const app = await connectApp(desktop.offer)
    const sentParams: unknown[] = []
    const invalidArgument: RpcResponse = {
      id: 'older-host',
      ok: false,
      error: { code: 'invalid_argument', message: "Unrecognized key: 'sessionId'" }
    }
    const page = await openPage(
      appClientWith(app, (send) => async (method, params, options) => {
        if (method === 'settings.mutateNativeChatSessionOptions') {
          sentParams.push(params)
          if (params && typeof params === 'object' && 'sessionId' in params) {
            return invalidArgument
          }
        }
        return send(method, params, options)
      })
    )

    await persistMobileStructuredOptionPicks({
      client: page,
      agent: 'claude',
      picks: [{ modelId: 'claude-haiku-4-5', optionId: 'model', value: 'claude-haiku-4-5' }],
      sessionId: BOT_SESSION_ID
    })

    expect(sentParams).toEqual([
      {
        type: 'apply-picks',
        agent: 'claude',
        picks: [{ modelId: 'claude-haiku-4-5', optionId: 'model', value: 'claude-haiku-4-5' }],
        sessionId: BOT_SESSION_ID
      },
      {
        type: 'apply-picks',
        agent: 'claude',
        picks: [{ modelId: 'claude-haiku-4-5', optionId: 'model', value: 'claude-haiku-4-5' }]
      }
    ])
    expect(desktop.readGlobalModel()).toBe('claude-haiku-4-5')

    // If the retry itself also gets invalid_argument, stop after that single retry.
    const repeatedParams: unknown[] = []
    const alwaysRejects = await openPage(
      appClientWith(app, (send) => async (method, params, options) => {
        if (method === 'settings.mutateNativeChatSessionOptions') {
          repeatedParams.push(params)
          return invalidArgument
        }
        return send(method, params, options)
      })
    )

    await persistMobileStructuredOptionPicks({
      client: alwaysRejects,
      agent: 'claude',
      picks: [{ modelId: 'claude-sonnet-4-6', optionId: 'model', value: 'claude-sonnet-4-6' }],
      sessionId: BOT_SESSION_ID
    })

    expect(repeatedParams).toHaveLength(2)
    expect(repeatedParams[0]).toMatchObject({ sessionId: BOT_SESSION_ID })
    expect(repeatedParams[1]).not.toHaveProperty('sessionId')
  })
})
