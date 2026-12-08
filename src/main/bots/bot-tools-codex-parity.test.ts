import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CodexAppServerRpc } from '../codex/app-server/codex-app-server-session'
import type * as SessionModule from '../codex/app-server/codex-app-server-session'
import { CodexAppServerRequestError } from '../codex/app-server/codex-app-server-request-error'
import { addBotTool, botToolProblems, type BotToolsCli } from './bot-tools-host'
import { connectBotTool, forgetBotToolSignIns } from './bot-tools-sign-in'
import { botFailure, botFailureEnglish } from '../../shared/bots/bot-failure-copy'
import { _resetSecretStoreForTests } from '../../shared/secure-storage/secret-store'
import {
  commitBotToolOAuth,
  newBotToolCredentialId,
  useBotToolCredentialsRoot
} from './bot-tool-credentials'
import { installFakeSealingStore } from './tool-relay/bot-tool-relay.test-fixtures'

const server = vi.hoisted(() => {
  const state: {
    loaded: Record<string, unknown>
    sessions: number
    calls: { method: string; params: Record<string, unknown> }[]
    answer: ((method: string) => unknown) | null
  } = { loaded: {}, sessions: 0, calls: [], answer: null }
  return state
})

vi.mock('../codex/app-server/codex-app-server-session', async (original) => ({
  ...(await original<typeof SessionModule>()),
  runCodexAppServerSession: async (
    _invocation: unknown,
    body: (rpc: CodexAppServerRpc) => Promise<unknown>
  ) => {
    server.sessions += 1
    return body({
      notify: () => {},
      request: async (method, params = {}) => {
        server.calls.push({ method, params })
        const own = server.answer?.(method)
        if (own !== undefined) {
          return own
        }
        if (method === 'config/read') {
          return { config: { mcp_servers: server.loaded } }
        }
        if (method === 'thread/start') {
          return { thread: { id: 'thread' } }
        }
        if (method === 'mcpServerStatus/list') {
          return {
            data: ['notion', 'linear', 'docs'].map((name) => ({ name, runtimeStatus: 'connected' }))
          }
        }
        if (method === 'mcpServer/oauth/login') {
          return { authorizationUrl: 'https://auth.example/login' }
        }
        throw new Error(`Unexpected ${method}`)
      }
    })
  }
}))

let cli: BotToolsCli
beforeEach(async () => {
  const folder = await mkdtemp(join(tmpdir(), 'codex-tool-parity-'))
  cli = {
    botId: 'bot',
    folder,
    signInFolder: folder,
    otherBotFolders: [],
    agent: 'codex',
    command: 'unused-codex',
    prefixArgs: [],
    env: {},
    accountHome: null
  }
  server.loaded = {}
  server.sessions = 0
  server.calls = []
  server.answer = null
  await addBotTool(cli, { name: 'notion', url: 'https://notion.example/mcp' })
  await addBotTool(cli, { name: 'linear', url: 'https://linear.example/mcp' })
})
afterEach(async () => {
  forgetBotToolSignIns(cli.botId)
  useBotToolCredentialsRoot(null)
  _resetSecretStoreForTests()
  await rm(cli.folder, { recursive: true, force: true })
})

const taken = (name: string) => ({
  kind: 'failed',
  detail: botFailureEnglish(botFailure('toolNameTakenByCodexStdio', { name }))
})
const opens = () => server.calls.filter(({ method }) => method === 'thread/start')

it('starts no Codex for signed-in-only URL tools, and shows their clash when it starts anyway', async () => {
  await rm(cli.folder, { recursive: true, force: true })
  useBotToolCredentialsRoot(join(cli.folder, 'credentials'))
  installFakeSealingStore()
  const id = newBotToolCredentialId()
  const url = 'https://signed-in.example/mcp'
  await addBotTool(
    cli,
    { name: 'notion', url, credential: id },
    new Map([[id, { url, signIn: true as const }]])
  )
  commitBotToolOAuth(cli.folder, id, (current) => ({
    url,
    grant: (current?.grant ?? 0) + 1,
    record: { resource: url, tokens: { access_token: 'fixture-token', token_type: 'bearer' } }
  }))
  server.loaded = { notion: { command: 'owner-server' } }
  expect(await botToolProblems(cli)).toEqual({})
  expect(await botToolProblems(cli, { remote: true })).toEqual({})
  expect(server.sessions).toBe(0)

  await addBotTool(cli, { name: 'docs', command: 'bot-server', args: [] })
  expect(await botToolProblems(cli)).toEqual({ notion: taken('notion') })
  expect(server.sessions).toBe(1)
  expect(opens()).toHaveLength(1)
})

it('reports a loaded-config clash instead of the inherited server’s connected status', async () => {
  server.loaded = { notion: { command: 'owner-server' } }
  expect(await botToolProblems(cli)).toEqual({ notion: taken('notion') })
  expect(opens().map(({ params }) => params.config)).toEqual([
    { 'mcp_servers.linear.url': 'https://linear.example/mcp' }
  ])
})

it('reports a bot command whose name belongs to a loaded URL server', async () => {
  await addBotTool(cli, { name: 'docs', command: 'bot-server', args: [] })
  server.loaded = { docs: { url: 'https://owner.example/mcp' } }
  expect(await botToolProblems(cli)).toEqual({ docs: taken('docs') })
  expect(opens().map(({ params }) => params.config)).toEqual([
    {
      'mcp_servers.notion.url': 'https://notion.example/mcp',
      'mcp_servers.linear.url': 'https://linear.example/mcp'
    }
  ])
})

it('records a remote check’s loaded clash before declining to open its owner’s command', async () => {
  server.loaded = { notion: { command: 'owner-server' } }
  expect(await botToolProblems(cli, { remote: true })).toEqual({
    notion: taken('notion'),
    linear: { kind: 'unconfirmed' }
  })
  expect(opens()).toEqual([])
})

it('retains a definitive clash when the next open fails for another reason', async () => {
  let opened = 0
  server.answer = (method) => {
    if (method !== 'thread/start') {
      return undefined
    }
    opened += 1
    if (opened === 1) {
      const text = 'url is not supported for stdio\nin `mcp_servers.notion`'
      throw new CodexAppServerRequestError('thread/start', -32600, text, text)
    }
    throw new Error('app-server closed')
  }
  expect(await botToolProblems(cli)).toEqual({
    notion: taken('notion'),
    linear: { kind: 'unconfirmed' }
  })
  expect(opens()).toHaveLength(2)
})

it('Connect reports the loaded clash before opening or signing in the owner’s server', async () => {
  server.loaded = { notion: { command: 'owner-server' } }
  await expect(connectBotTool(cli.botId, 'notion', async () => cli)).rejects.toThrow(
    taken('notion').detail
  )
  expect(server.calls.map(({ method }) => method)).toEqual(['config/read'])
})

it('Connect reports a conflict found at open before a retry can hide that reason', async () => {
  server.answer = (method) => {
    if (method === 'thread/start') {
      const text = 'url is not supported for stdio\nin `mcp_servers.notion`'
      throw new CodexAppServerRequestError(method, -32600, text, text)
    }
    return undefined
  }
  await expect(connectBotTool(cli.botId, 'notion', async () => cli)).rejects.toThrow(
    taken('notion').detail
  )
  expect(opens()).toHaveLength(1)
  expect(server.calls.map(({ method }) => method)).not.toContain('mcpServer/oauth/login')
})
