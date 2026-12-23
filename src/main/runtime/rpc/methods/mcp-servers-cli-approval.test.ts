import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore
} from '../../../../shared/secure-storage/secret-store'
import { useBotToolCredentialsRoot } from '../../../bots/bot-tool-credentials'
import { setBotToolOAuthDeps } from '../../../bots/tool-oauth/bot-tool-oauth'
import { setMcpServerAgentEnabled } from '../../../mcp-servers/mcp-host-list'
import { PluginAuditLog } from '../../../plugins/logging/plugin-audit-log'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcCallerIdentity } from '../callers/rpc-caller-identity'
import { RpcDispatcher } from '../dispatcher'
import { MCP_SERVER_METHODS } from './mcp-servers'
import { MCP_SERVER_SIGN_IN_METHODS } from './mcp-servers-sign-in'

const place = vi.hoisted(() => ({ folder: '' }))
vi.mock('../../../mcp-servers/mcp-host-list-folder', () => ({
  mcpHostListFolder: () => place.folder
}))

const CLI: RpcCallerIdentity = { kind: 'local-cli' }
const DESKTOP: RpcCallerIdentity = { kind: 'desktop' }
const PHONE: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'd' }
/** This computer's CLI, a paired computer's, and a caller nothing identifies. */
const NOT_PEOPLE = [CLI, { ...PHONE, agent: true as const }, null]
const DOCS = { source: 'npx -y @acme/docs-mcp', name: 'docs' }
const block = (server: object, name = 'docs') => ({
  source: JSON.stringify({ mcpServers: { [name]: server } })
})

let fetched: string[]
let dispatcher: RpcDispatcher

/** `was` is `ok` or the refusal's code, `approve` the fingerprint it offers, `text` all of it. */
async function call(method: string, params: object, caller: RpcCallerIdentity | null = CLI) {
  const response = await dispatcher.dispatch(
    { id: '1', authToken: 't', method: `mcpServers.${method}`, params },
    caller ? { caller } : { clientKind: 'runtime' }
  )
  const text = JSON.stringify(response)
  const approve = /"approvalFingerprint":"([^"]+)"/.exec(text)?.[1]
  return { was: response.ok ? 'ok' : response.error.code, approve, text }
}
const outcome = async (...args: Parameters<typeof call>) => (await call(...args)).was

const stored = (): { id: string; name: string }[] => {
  try {
    return JSON.parse(readFileSync(join(place.folder, '.orca', 'bot-tools.json'), 'utf8')).servers
  } catch {
    return []
  }
}
const names = () => stored().map(({ name }) => name)
async function addedByPerson(params: object = DOCS): Promise<string> {
  expect(await outcome('add', params, DESKTOP)).toBe('ok')
  return stored().at(-1)!.id
}

beforeEach(() => {
  place.folder = mkdtempSync(join(tmpdir(), 'mcp-cli-approval-'))
  useBotToolCredentialsRoot(join(place.folder, 'credentials'))
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(`sealed(${text})`, 'utf8'),
    decryptString: (cipher) => cipher.toString('utf8').replace(/^sealed\((.*)\)$/s, '$1'),
    describeProtectionGap: () => null
  })
  fetched = []
  const serverInfo = { name: 'docs', version: '1' }
  const result = { protocolVersion: '2025-06-18', capabilities: {}, serverInfo }
  setBotToolOAuthDeps({
    lookup: async () => ['93.184.216.34'],
    // A server that needs no sign-in: it answers `initialize` and publishes no OAuth metadata.
    fetch: async (url) => {
      fetched.push(new URL(String(url)).host)
      return new URL(String(url)).pathname === '/mcp'
        ? Response.json({ jsonrpc: '2.0', id: 1, result })
        : new Response(null, { status: 404 })
    }
  })
  const runtime = {
    getRuntimeId: () => 'host',
    notifyMcpServersChanged: () => {},
    listRepos: () => [{ id: 'repo-1', displayName: 'website' }],
    listVisibleFolderWorkspaces: () => [],
    lookAround: {
      botOfLook: (id: string) => (id === 'look' ? 'scout' : null),
      botOfTidyUp: () => null
    }
  }
  dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list methods read only these members.
    runtime: runtime as unknown as OrcaRuntimeService,
    methods: [...MCP_SERVER_METHODS, ...MCP_SERVER_SIGN_IN_METHODS]
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  setBotToolOAuthDeps({})
  useBotToolCredentialsRoot(null)
  _resetSecretStoreForTests()
  rmSync(place.folder, { recursive: true, force: true })
})

it('adds, and contacts the address, only once the call carries its own code', async () => {
  const remote = { source: 'https://docs.example/mcp', name: 'docs' }
  for (const caller of NOT_PEOPLE) {
    expect(await outcome('add', remote, caller)).toBe('approval_required')
  }
  const wrong = await call('add', { ...remote, approve: 'add1-00000000' })
  expect(wrong.was).toBe('approval_stale')
  expect([names(), fetched]).toEqual([[], []])

  expect(await outcome('add', { ...remote, approve: wrong.approve })).toBe('ok')
  expect([names(), fetched[0]]).toEqual([['docs'], 'docs.example'])
})

it('needs a new add code when anything that decides what runs changes, but not a key’s value', async () => {
  const command = { command: 'npx', args: ['-y', 'docs'], env: { DOCS_KEY: 'one' } }
  const { approve } = await call('add', block(command))
  for (const changed of [
    block(command, 'docs2'),
    block({ ...command, command: 'bunx' }),
    block({ ...command, args: ['-y docs'] }),
    block({ ...command, env: { DOCS_KEY: 'one', NODE_OPTIONS: 'x' } }),
    { ...block(command), agentsOff: ['codex'] },
    { ...block(command), workspaces: { later: false, on: ['repo-1'], off: [] } }
  ]) {
    expect(await outcome('add', { ...changed, approve })).toBe('approval_stale')
  }
  const team = (name: string) => ({ source: `https://docs.example/mcp?team=${name}`, name: 'docs' })
  const address = await call('add', team('a'))
  expect(await outcome('add', { ...team('b'), approve: address.approve })).toBe('approval_stale')
  expect(names()).toEqual([])

  const otherValue = block({ ...command, env: { DOCS_KEY: 'two' } })
  expect(await outcome('add', { ...otherValue, approve })).toBe('ok')
})

it('adds once when a code is used twice at once, and changes nothing for a taken name', async () => {
  const { approve } = await call('add', DOCS)
  const twice = [outcome('add', { ...DOCS, approve }), outcome('add', { ...DOCS, approve })]
  expect((await Promise.all(twice)).sort()).toEqual(['mcp_server_name_taken', 'ok'])
  const before = stored()
  const mcpServers = { fresh: { command: 'fresh' }, docs: { command: 'other' } }
  for (const params of [{ ...DOCS, approve }, { source: JSON.stringify({ mcpServers }) }]) {
    expect(await outcome('add', params)).toBe('mcp_server_name_taken')
  }
  expect(stored()).toEqual(before)
})

it('refuses to switch off an agent this host doesn’t know, which would stay on', async () => {
  const { approve, text } = await call('add', { ...DOCS, agentsOff: ['cluade'] })
  expect([approve, text.includes('cluade')]).toEqual([undefined, true])
})

it('never answers or logs a key, the end of an address or a password in one', async () => {
  const command = ['--api-key', 'SECRET', '--token=SECRET', 'postgres://me:SECRET@db/x']
  const header = ['--header', 'X-Team: SECRET', 'https://up.example/?k=SECRET']
  for (const server of [
    { url: 'https://docs.example/mcp?key=SECRET', headers: { Authorization: 'Bearer SECRET' } },
    { command: 'npx', args: [...command, ...header], env: { Authorization: 'SECRET' } }
  ]) {
    const add = await call('add', block(server))
    expect(await outcome('add', { ...block(server), approve: add.approve })).toBe('ok')
    const { id } = stored()[0]!
    const remove = await call('remove', { id })
    expect(await outcome('remove', { id, approve: remove.approve })).toBe('ok')
    for (const { text } of [add, remove]) {
      expect(text).toContain('Authorization')
      expect(text).not.toContain('SECRET')
    }
  }
  const log = readFileSync(join(place.folder, 'audit.log'), 'utf8')
  expect(log).toContain('cli:local')
  expect(log).not.toMatch(/SECRET|example|npx/)
})

it('removes only with the code of the server as it stands, and once', async () => {
  const id = await addedByPerson()
  for (const caller of NOT_PEOPLE) {
    expect(await outcome('remove', { id }, caller)).toBe('approval_required')
  }
  expect(await outcome('remove', { id, approve: 'rm1-00000000' })).toBe('approval_stale')
  const { approve: old } = await call('remove', { id })
  await setMcpServerAgentEnabled(id, 'codex', false)
  expect(await outcome('remove', { id, approve: old })).toBe('approval_stale')
  expect(names()).toEqual(['docs'])

  const { approve } = await call('remove', { id })
  const twice = [outcome('remove', { id, approve }), outcome('remove', { id, approve })]
  expect((await Promise.all(twice)).sort()).toEqual(['mcp_server_gone', 'ok'])
  // The same server added again is another one: its keys and sign-in may differ.
  expect(await outcome('remove', { id: await addedByPerson(), approve })).toBe('approval_stale')
})

it('says which kinds of keys go with a removed server', async () => {
  for (const [source, said] of [
    ['https://docs.example/mcp?key=SECRET', 'the key in its address, no sign-in'],
    ['docs-mcp --api-key SECRET', 'the key in its command, no sign-in'],
    ['DOCS_KEY=SECRET docs-mcp', 'its keys (DOCS_KEY), no sign-in'],
    ['docs-mcp', 'no keys, no sign-in']
  ] as const) {
    const id = await addedByPerson({ source })
    expect((await call('remove', { id })).text).toContain(`Goes with it: ${said}.`)
  }
})

it('keeps a server whose key changed, or that changed between the check and the removal', async () => {
  const id = await addedByPerson(block({ command: 'docs', env: { DOCS_KEY: 'one' } }))
  const { approve: old } = await call('remove', { id })
  const { version } = JSON.parse((await call('details', { id }, DESKTOP)).text).result
  const env = [{ key: 'DOCS_KEY', value: 'two' }]
  const config = { name: 'docs', command: 'docs', args: [], env }
  expect(await outcome('update', { id, version, config }, DESKTOP)).toBe('ok')
  const { was, approve } = await call('remove', { id, approve: old })
  expect(was).toBe('approval_stale')

  vi.spyOn(PluginAuditLog.prototype, 'record').mockImplementationOnce(async () => {
    await setMcpServerAgentEnabled(id, 'codex', false)
  })
  expect(await outcome('remove', { id, approve })).toBe('approval_stale')
  expect(names()).toEqual(['docs'])
})

it('refuses a bot’s read-only run even with the right code', async () => {
  const id = await addedByPerson({ source: 'kept', name: 'kept' })
  const { approve: add } = await call('add', DOCS)
  const { approve: remove } = await call('remove', { id })
  for (const { text } of [
    await call('add', { ...DOCS, approve: add, callerSessionId: 'look' }),
    await call('remove', { id, approve: remove, callerSessionId: 'look' })
  ]) {
    expect(text).toContain('Looking around can only read')
  }
  expect(names()).toEqual(['kept'])
})

it('keeps every other change to the list, and its sign-ins, to people', async () => {
  const id = await addedByPerson()
  const before = stored()
  const config = { name: 'docs', command: 'other', args: [], env: [] }
  for (const [method, params] of Object.entries({
    update: { id, version: '0'.repeat(64), config },
    setAgentEnabled: { id, agent: 'codex', enabled: false },
    setWorkspaces: { id, workspaces: { later: false, on: [], off: [] } },
    setSharedProcess: { id, enabled: true },
    move: { key: 'k' },
    copy: { key: 'k' },
    'agentFiles.allow': { agent: 'cursor', allowed: true },
    'signIn.start': { id, mode: 'paste' },
    signOut: { id }
  })) {
    for (const caller of NOT_PEOPLE) {
      expect(await outcome(method, params, caller), method).toBe('mcp_server_not_for_caller')
    }
  }
  expect(stored()).toEqual(before)
})

it('lets a window and a phone add and remove as before', async () => {
  for (const caller of [DESKTOP, PHONE]) {
    expect(await outcome('add', { source: 'docs-mcp' }, caller)).toBe('ok')
    expect(await outcome('add', { source: 'docs-mcp' }, caller)).toBe('ok')
    // A paste's own name still moves to a free one.
    expect(names()).toEqual(['docs', 'docs-2'])
    for (const { id } of stored()) {
      expect(await outcome('remove', { id }, caller)).toBe('ok')
    }
  }
})
