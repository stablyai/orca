import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  closeAdmittedEnvironmentStore,
  useInlineEnvironmentStoreForCli
} from '#shared/remote-runtime/host-store/runtime-environment-store-execution'
import { encodePairingOffer } from '#shared/remote-runtime/pairing/pairing'
import { answerWithTools } from '../../main/mcp-servers/agent-files/mcp-tool-server'
import { runCliMain } from '../cli-main'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { addEnvironmentFromPairingCode } from '../runtime/pairing/environments'
import { botMcpTools } from './mcp-bot-tools'

const BOTS = [
  { id: 'b-1', name: 'Scout', avatar: 'mascot:fox' },
  { id: 'b-2', name: 'Ledger', avatar: null },
  { id: 'b-3', name: 'Twin', avatar: null },
  { id: 'b-4', name: 'twin', avatar: null }
]

const Answer = z.object({
  content: z.tuple([z.object({ text: z.string() })]),
  isError: z.boolean().optional()
})

/** The SDK's own client against the bot tools, over a host that records what it is asked to change. */
async function connect() {
  const updates: unknown[] = []
  const fake = {
    call: async (method: string, params?: { botId: string; updates: { name: string } }) => {
      if (method === 'bots.list') {
        const botSidebarFolders = {
          folders: [{ id: 'f-1', name: 'Release', folded: false, keys: ['local/b-1', 'other/b-2'] }]
        }
        return { result: { bots: BOTS, botSidebarFolders } }
      }
      if (method === 'bots.roster') {
        const bots = BOTS.slice(0, 2).map(({ id, name }) => ({
          id,
          name,
          agent: 'codex',
          paused: false,
          specialty: id === 'b-1' ? 'Finds things.' : null,
          linked: []
        }))
        return { result: { bots } }
      }
      if (method !== 'bots.update' || !params) {
        throw new Error(`unexpected ${method}`)
      }
      updates.push(params)
      if (params.updates.name.toLowerCase() === 'ledger') {
        throw new RuntimeClientError('bot_name_taken', 'bot_name_taken')
      }
      return { result: { bot: { id: params.botId, name: params.updates.name } } }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bot tools use only `call`, whose overloads no plain object satisfies.
  const host = fake as unknown as HandlerContext['client']
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  answerWithTools(serverSide, '9.9.9', botMcpTools(host))
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(clientSide)
  const call = async (name: string, args: Record<string, unknown>) => {
    const { content, isError } = Answer.parse(await client.callTool({ name, arguments: args }))
    const [{ text }] = content
    return isError ? { refused: text } : JSON.parse(text)
  }
  return { client, call, updates }
}

it('serves the bot tools to an MCP client', async () => {
  const { client, call } = await connect()
  expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([
    'list_bots',
    'rename_bot'
  ])
  expect(await call('list_bots', {})).toEqual({
    bots: [
      {
        id: 'b-1',
        name: 'Scout',
        purpose: 'Finds things.',
        agent: 'codex',
        picture: 'mascot:fox',
        folder: 'Release'
      },
      { id: 'b-2', name: 'Ledger', purpose: null, agent: 'codex', picture: null, folder: null }
    ]
  })
  await expect(client.callTool({ name: 'delete_bot', arguments: {} })).rejects.toThrow(
    'Unknown tool'
  )
})

it('renames only the bot named, sending the host nothing but its name', async () => {
  const { call, updates } = await connect()
  expect(await call('rename_bot', { bot: 'scout', name: '  Ranger ' })).toEqual({
    id: 'b-1',
    name: 'Ranger',
    previousName: 'Scout'
  })
  await call('rename_bot', { bot: 'b-4', name: 'Second' })
  expect(updates).toEqual([
    { botId: 'b-1', updates: { name: 'Ranger' } },
    { botId: 'b-4', updates: { name: 'Second' } }
  ])
})

it('refuses an unclear rename before the host is asked to change anything', async () => {
  const { call, updates } = await connect()
  for (const [args, reason] of [
    [{ bot: 'Scout', name: '   ' }, 'Missing bot name'],
    [{ bot: 'Scout', name: 'a\nb' }, 'control characters'],
    [{ bot: ' ', name: 'Ranger' }, 'Missing bot'],
    [{ bot: 'Nobody', name: 'Ranger' }, 'No bot has the id or name "Nobody"'],
    [{ bot: 'Twin', name: 'Ranger' }, 'Pass one id: b-3, b-4'],
    [{ bot: 'Scout', name: 'Ranger', members: [] }, 'members'],
    [{ bot: 'Scout' }, 'name']
  ] as const) {
    expect((await call('rename_bot', args)).refused).toContain(reason)
  }
  expect(updates).toEqual([])
  expect((await call('rename_bot', { bot: 'Scout', name: 'Ledger' })).refused).toBe(
    'Another bot is already named "Ledger". Choose a different name.'
  )
})

const REAL_STDIN = Object.getOwnPropertyDescriptor(process, 'stdin')!
const REAL_STDOUT = Object.getOwnPropertyDescriptor(process, 'stdout')!

afterEach(() => {
  Object.defineProperty(process, 'stdin', REAL_STDIN)
  Object.defineProperty(process, 'stdout', REAL_STDOUT)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = undefined
})

/** Runs `orca mcp serve` over stand-in stdio for one rename; returns the host each change went to. */
async function renameThroughServe(argv: string[]): Promise<(string | null)[]> {
  const changed: (string | null)[] = []
  vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async function (
    this: RuntimeClient,
    method
  ) {
    if (method === 'bots.update') {
      changed.push(this.environmentSelector)
    }
    const result = method === 'bots.list' ? { bots: BOTS } : { bot: { id: 'b-1', name: 'Ranger' } }
    return { id: 'call', ok: true, result, _meta: { runtimeId: 'host' } }
  })
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  Object.defineProperty(process, 'stdin', { value: stdin, configurable: true })
  Object.defineProperty(process, 'stdout', { value: stdout, configurable: true })
  const answered = new Promise((resolve) => stdout.once('data', resolve))
  const served = runCliMain(['mcp', 'serve', ...argv], process.cwd())
  const params = { name: 'rename_bot', arguments: { bot: 'Scout', name: 'Ranger' } }
  stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params })}\n`)
  await answered
  stdin.end()
  await served
  return changed
}

it('renames on the paired server the command selects, never on this computer instead', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-mcp-serve-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', userDataPath)
  for (const name of ['ORCA_ENVIRONMENT', 'ORCA_PAIRING_CODE', 'ORCA_REMOTE_PAIRING']) {
    vi.stubEnv(name, '')
  }
  useInlineEnvironmentStoreForCli()
  try {
    await addEnvironmentFromPairingCode(userDataPath, {
      name: 'other-mac',
      pairingCode: encodePairingOffer({
        v: 2,
        endpoint: 'ws://127.0.0.1:1',
        deviceToken: 'token',
        publicKeyB64: Buffer.alloc(32, 1).toString('base64')
      })
    })
    expect(await renameThroughServe(['--environment', 'other-mac'])).toEqual(['other-mac'])
    vi.stubEnv('ORCA_ENVIRONMENT', 'other-mac')
    expect(await renameThroughServe([])).toEqual(['other-mac'])
    expect(await renameThroughServe(['--environment', 'local'])).toEqual([null])
  } finally {
    await closeAdmittedEnvironmentStore()
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
