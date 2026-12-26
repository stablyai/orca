import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHostDeps } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { StructuredAgentSessionIdleDeath } from '../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import type { ApiKeyAgentDeps } from './api-key-agent'
import { setup } from './api-key-agent.test-fixtures'
import { endBotLaunchKeyGrants, withBotChatKeyEnv, withBotLaunchKeyEnv } from './api-key-bot-launch'
import type { ApiKeyGatewayPort } from './api-key-env'
import { ApiKeyGrants } from './api-key-grants'

const current = vi.hoisted(() => {
  const live: { deps: ApiKeyAgentDeps | null; gateway: ApiKeyGatewayPort | null } = {
    deps: null,
    gateway: null
  }
  return live
})
vi.mock('./api-key-agent-host', () => ({ loadApiKeyAgentDeps: async () => current.deps }))
vi.mock('./api-key-gateway', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  apiKeyGateway: () => current.gateway
}))

type UserClose = Parameters<NonNullable<StructuredAgentSessionHostDeps['onUserClosedProvider']>>[0]

const relay = { grant: async () => ({ origin: 'http://127.0.0.1:1', token: 'relay-token' }) }

afterEach(() => {
  current.deps = null
  current.gateway = null
})

function keyed() {
  const gateway = { grants: new ApiKeyGrants(), origin: async () => 'http://127.0.0.1:9' }
  current.deps = setup().deps
  current.gateway = gateway
  /** A launch of bot-1's chat `sessionId` at `fence`; resolves to its key grant's token. */
  const launch = async (sessionId: string, fence: number): Promise<string> => {
    const tools = await SessionMcpTools.for(
      relay,
      { bot: { botId: 'bot-1', folder: '/tmp/bot-1' }, agent: 'claude' },
      {}
    )
    const withKeys = await withBotLaunchKeyEnv(tools, { botId: 'bot-1', sessionId, fence })
    const token = withKeys.env.ALLOW_BASE_URL?.split('/')[3]
    if (!token) {
      throw new Error('the launch got no key')
    }
    return token
  }
  return { grants: gateway.grants, launch }
}

describe("a bot chat's key grants end with the launch they went to", () => {
  it("a person's close of the chat's agent ends its launch's grants", async () => {
    const { grants, launch } = keyed()
    const token = await launch('s1', 3)
    const other = await launch('s2', 3)
    const closed: UserClose = { sessionId: 's1', fence: 3 }
    endBotLaunchKeyGrants(closed)
    expect(grants.live(token)).toBeNull()
    expect(grants.live(other)).not.toBeNull()
  })

  it("an idle death of the chat's agent ends its launch's grants", async () => {
    const { grants, launch } = keyed()
    const token = await launch('s1', 3)
    const death: StructuredAgentSessionIdleDeath = { sessionId: 's1', fence: 3, reason: 'exited' }
    endBotLaunchKeyGrants(death)
    expect(grants.live(token)).toBeNull()
  })

  it("leaves a relaunch's grants alone when the older launch's stop is reported after it", async () => {
    const { grants, launch } = keyed()
    const old = await launch('s1', 3)
    const relaunched = await launch('s1', 4)
    expect(grants.live(old)).toBeNull()
    endBotLaunchKeyGrants({ sessionId: 's1', fence: 3 })
    expect(grants.live(relaunched)).not.toBeNull()
    endBotLaunchKeyGrants({ sessionId: 's1', fence: 4 })
    expect(grants.live(relaunched)).toBeNull()
  })
})

describe("a chat's launch tools", () => {
  const botTools = () =>
    SessionMcpTools.for(
      relay,
      { bot: { botId: 'bot-1', folder: '/tmp/bot-1' }, agent: 'claude' },
      {}
    )

  it('go out unchanged for a chat no bot launched', async () => {
    keyed()
    const tools = await botTools()
    const record = { sessionId: 's1', lease: { runtimeFence: 3 } }
    expect(await withBotChatKeyEnv(tools, null, record)).toBe(tools)
  })

  it("get the bot's keys under a grant for the launch's own fence", async () => {
    const { grants } = keyed()
    const record = { sessionId: 's1', lease: { runtimeFence: 3 } }
    const withKeys = await withBotChatKeyEnv(await botTools(), { id: 'bot-1' }, record)
    const token = withKeys.env.ALLOW_BASE_URL?.split('/')[3] ?? ''
    expect(grants.live(token)).not.toBeNull()
    endBotLaunchKeyGrants({ sessionId: 's1', fence: 2 })
    expect(grants.live(token)).not.toBeNull()
    endBotLaunchKeyGrants({ sessionId: 's1', fence: 3 })
    expect(grants.live(token)).toBeNull()
  })
})
