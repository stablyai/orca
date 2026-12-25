import { mkdir, mkdtemp, rm } from 'node:fs/promises'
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
    args: (readonly string[] | undefined)[]
    calls: { method: string; params: Record<string, unknown> }[]
    answer: ((method: string) => unknown) | null
  } = { loaded: {}, sessions: 0, args: [], calls: [], answer: null }
  return state
})

/** The first server the thread adds over a loaded one of the other kind. */
function loadedClash(config: unknown): string | undefined {
  const keys = typeof config === 'object' && config !== null ? Object.keys(config) : []
  for (const key of keys) {
    const [, name, kind] = /^mcp_servers\.([^.]+)\.(url|command)$/.exec(key) ?? []
    const own = name ? server.loaded[name] : null
    if (typeof own === 'object' && own !== null && !(kind in own)) {
      return name
    }
  }
  return undefined
}

vi.mock('../codex/app-server/codex-app-server-session', async (original) => ({
  ...(await original<typeof SessionModule>()),
  runCodexAppServerSession: async (
    invocation: { args?: readonly string[] },
    body: (rpc: CodexAppServerRpc) => Promise<unknown>
  ) => {
    server.sessions += 1
    server.args.push(invocation.args)
    return body({
      notify: () => {},
      request: async (method, params = {}) => {
        server.calls.push({ method, params })
        const own = server.answer?.(method)
        if (own !== undefined) {
          return own
        }
        if (method === 'thread/start') {
          const clash = loadedClash(params.config)
          if (clash) {
            // Codex's own refusal of a URL and a command merged under one name, either way round.
            const text = `url is not supported for stdio\nin \`mcp_servers.${clash}\``
            throw new CodexAppServerRequestError(method, -32600, text, text)
          }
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
  server.args = []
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

const methods = () => server.calls.map(({ method }) => method)

it('starts no Codex for signed-in-only URL tools', async () => {
  await rm(cli.folder, { recursive: true, force: true })
  await mkdir(cli.folder, { recursive: true })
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
  expect(await botToolProblems(cli)).toEqual({})
  expect(await botToolProblems(cli, { remote: true })).toEqual({})
  expect(server.sessions).toBe(0)
})

it('checks with one open and no config read when Codex accepts the thread', async () => {
  expect(await botToolProblems(cli)).toEqual({})
  expect(methods()).toEqual(['thread/start', 'mcpServerStatus/list'])
  expect(server.args).toEqual([
    ['-c', 'approval_policy=on-request', '-c', 'features.plugins=false', 'app-server']
  ])
})

it('reports a server Codex refuses at open and checks the rest', async () => {
  server.loaded = { notion: { command: 'owner-server' } }
  expect(await botToolProblems(cli)).toEqual({ notion: taken('notion') })
  expect(opens().map(({ params }) => params.config)).toEqual([
    {
      'mcp_servers.notion.url': 'https://notion.example/mcp',
      'mcp_servers.linear.url': 'https://linear.example/mcp'
    },
    { 'mcp_servers.linear.url': 'https://linear.example/mcp' }
  ])
  expect(methods()).not.toContain('config/read')
})

it('reports a bot command whose name belongs to a loaded URL server', async () => {
  await addBotTool(cli, { name: 'docs', command: 'bot-server', args: [] })
  server.loaded = { docs: { url: 'https://owner.example/mcp' } }
  expect(await botToolProblems(cli)).toEqual({ docs: taken('docs') })
  expect(opens().at(-1)?.params.config).toEqual({
    'mcp_servers.notion.url': 'https://notion.example/mcp',
    'mcp_servers.linear.url': 'https://linear.example/mcp'
  })
})

it('stops a remote check at a refusal rather than open its owner’s command', async () => {
  server.loaded = { notion: { command: 'owner-server' } }
  expect(await botToolProblems(cli, { remote: true })).toEqual({
    notion: taken('notion'),
    linear: { kind: 'unconfirmed' }
  })
  expect(methods()).toEqual(['thread/start'])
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

it('Connect opens once and signs in with no config read when Codex accepts the thread', async () => {
  expect(await connectBotTool(cli.botId, 'notion', async () => cli)).toEqual({
    authorizationUrl: 'https://auth.example/login'
  })
  expect(methods().slice(0, 2)).toEqual(['thread/start', 'mcpServer/oauth/login'])
  expect(methods()).not.toContain('config/read')
})

it('Connect reports its server refused at open and never signs in', async () => {
  server.loaded = { notion: { command: 'owner-server' } }
  await expect(connectBotTool(cli.botId, 'notion', async () => cli)).rejects.toThrow(
    taken('notion').detail
  )
  expect(methods()).toEqual(['thread/start'])
})

it('Connect still signs in when Codex refuses another of the bot’s servers', async () => {
  server.loaded = { linear: { command: 'owner-server' } }
  await connectBotTool(cli.botId, 'notion', async () => cli)
  expect(opens()).toHaveLength(2)
  expect(server.calls[2]).toEqual({
    method: 'mcpServer/oauth/login',
    params: { name: 'notion', threadId: 'thread' }
  })
})
