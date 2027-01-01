import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotToolServer } from '#shared/bot-tools'
import {
  _resetSecretStoreForTests,
  getSecretStore,
  setSecretStore
} from '#shared/secure-storage/secret-store'
import {
  botToolCredentialsPath,
  commitBotToolOAuth,
  useBotToolCredentialsRoot
} from '../../../../bots/tools/bot-tool-credentials'
import type * as BotToolsFile from '../../../../bots/tools/bot-tools-file'
import { changeBotToolServers } from '../../../../bots/tools/bot-tools-file'
import { setBotToolOAuthDeps } from '../../../../bots/tool-oauth/bot-tool-oauth'
import { setMcpServerAgentEnabled } from '../../../../mcp-servers/mcp-host-list'
import { PluginAuditLog } from '../../../../plugins/logging/plugin-audit-log'
import { installProviderRelayRoute } from '../../../../provider-relay/provider-relay-route'
import { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcCallerIdentity } from '../../callers/rpc-caller-identity'
import { RpcDispatcher } from '../../dispatcher'
import { readRuntimeMetadata } from '../../server/runtime-metadata'
import { OrcaRuntimeRpcServer } from '../../server/runtime-rpc'
import { openFramedSession } from '../../server/runtime-rpc-test-harness'
import { MCP_SERVER_METHODS } from './mcp-servers'
import { MCP_SERVER_AGENT_FILE_METHODS } from './mcp-servers-agent-files'
import { MCP_SERVER_SIGN_IN_METHODS } from './mcp-servers-sign-in'

const place = vi.hoisted(() => ({ folder: '' }))
vi.mock('../../../../mcp-servers/mcp-host-list-folder', () => ({
  mcpHostListFolder: () => place.folder
}))
/** Runs once a change to the list is queued, before its turn comes. */
const change = vi.hoisted(() => ({ queued: () => {} }))
vi.mock('../../../../bots/tools/bot-tools-file', async (importOriginal) => {
  const real = await importOriginal<typeof BotToolsFile>()
  const changeBotToolEntries: typeof real.changeBotToolEntries = (...args) => {
    const written = real.changeBotToolEntries(...args)
    change.queued()
    return written
  }
  return { ...real, changeBotToolEntries }
})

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
/** Runs while the host waits for an address's answer, with the signal that ends the wait. */
let whileFetching: (signal: AbortSignal) => Promise<void>
let runtime: OrcaRuntimeService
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

const listFile = () => join(place.folder, '.orca', 'bot-tools.json')
const stored = (): (BotToolServer & { id: string })[] => {
  try {
    return JSON.parse(readFileSync(listFile(), 'utf8')).servers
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
  whileFetching = async () => {}
  const serverInfo = { name: 'docs', version: '1' }
  const result = { protocolVersion: '2025-06-18', capabilities: {}, serverInfo }
  setBotToolOAuthDeps({
    lookup: async () => ['93.184.216.34'],
    // A server that needs no sign-in: it answers `initialize` and publishes no OAuth metadata.
    fetch: async (url, init) => {
      fetched.push(new URL(String(url)).host)
      await whileFetching(init!.signal!)
      return new URL(String(url)).pathname.startsWith('/mcp')
        ? Response.json({ jsonrpc: '2.0', id: 1, result })
        : new Response(null, { status: 404 })
    }
  })
  runtime = new OrcaRuntimeService()
  vi.spyOn(runtime.parts.bots.lookAround, 'botOfLook').mockImplementation((id) =>
    id === 'look' ? 'scout' : null
  )
  dispatcher = new RpcDispatcher({
    runtime,
    methods: [
      ...MCP_SERVER_METHODS,
      ...MCP_SERVER_AGENT_FILE_METHODS,
      ...MCP_SERVER_SIGN_IN_METHODS
    ]
  })
})
afterEach(() => {
  change.queued = () => {}
  vi.restoreAllMocks()
  installProviderRelayRoute(null)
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

it('gives a code only this host can work out, so none confirms a guess away from it', async () => {
  const params = { source: 'https://docs.example/mcp?key=HUSH', name: 'docs' }
  const { approve } = await call('add', params)
  expect((await call('add', params)).approve).toBe(approve)
  // A new start of the daemon brings a new key.
  const started = { getDaemonIdentity: () => ({ launchNonce: 'next' }) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The key reads only this of a route.
  installProviderRelayRoute({ current: async () => started } as never)
  expect((await call('add', params)).approve).not.toBe(approve)
})

it('refuses a file whole when it can’t take one of its servers as written', async () => {
  const source = (other: object) =>
    JSON.stringify({ mcpServers: { good: { command: 'good' }, other } })
  for (const other of [
    { type: 'sse', url: 'https://docs.example/sse' },
    { command: 'other', disabled: true }
  ]) {
    const { approve, text } = await call('add', { source: source(other) })
    expect([approve, text.includes('other')]).toEqual([undefined, true])
  }
  // Two keys that make one name: each is kept, and shown with the name it gets.
  const twice = JSON.stringify({ 'my.docs': { command: 'one' }, 'my-docs': { command: 'two' } })
  const same = await call('add', { source: `{"mcpServers":${twice}}` })
  expect(same.was).toBe('approval_required')
  expect(same.text).toContain('- my-docs-2: one')
  expect(same.text).toContain('- my-docs: two')
  // JSON keeps the last of a key given twice, without a word.
  const [one, two] = ['{"command":"one"}', '{"command":"two"}']
  for (const [text, name] of [
    [`{"mcpServers":{"docs":${one},"docs":${two}}}`, 'docs'],
    [`"docs":${one},"docs":${two}`, 'docs'],
    [`{"mcpServers":{"docs":${one}},"mcpServers":{"other":${two}}}`, 'mcpServers'],
    [`{"mcpServers":{"docs":${one}},"servers":{"other":${two}}}`, 'other'],
    [`claude mcp add-json docs '{"command":"one","disabled":true}'`, 'docs'],
    [`{"mcpServers":{"my.docs":{"command":"one","disabled":true}}}`, 'my.docs']
  ] as const) {
    const { approve, text: said } = await call('add', { source: text })
    expect([approve, said.includes(`can’t add ${name} as`)]).toEqual([undefined, true])
  }
  const apart = { source: `{"mcpServers":{"docs":${one},"other":${two}},"servers":{}}` }
  expect(await outcome('add', apart)).toBe('approval_required')
  // A person's paste adds the rest, as before.
  await addedByPerson({ source: source({ type: 'sse', url: 'https://docs.example/sse' }) })
  expect(names()).toEqual(['good'])
})

it('adds nothing when the caller hangs up while an address is checked', async () => {
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath: place.folder,
    methods: MCP_SERVER_METHODS
  })
  await server.start()
  try {
    const { authToken, transports } = readRuntimeMetadata(place.folder)!
    const { endpoint } = transports.find(({ kind }) => kind !== 'websocket')!
    const params = { source: 'https://docs.example/mcp', name: 'docs' }
    const { approve } = await call('add', params)
    const request = { id: '1', authToken, method: 'mcpServers.add', params: { ...params, approve } }
    const record = vi.spyOn(PluginAuditLog.prototype, 'record')
    whileFetching = async (signal) => {
      session.socket.destroy()
      // A host that doesn't hear the hang-up goes on, and adds.
      await vi.waitUntil(() => signal.aborted).catch(() => undefined)
    }
    const session = openFramedSession(endpoint, request)
    await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(2))
    expect(names()).toEqual([])

    whileFetching = async () => {}
    await openFramedSession(endpoint, request).done
    expect(names()).toEqual(['docs'])
  } finally {
    await server.stop()
  }
})

it('adds nothing when the caller hangs up while the write waits its turn', async () => {
  const { approve } = await call('add', DOCS)
  const request = {
    id: '1',
    authToken: 't',
    method: 'mcpServers.add',
    params: { ...DOCS, approve }
  }
  const caller = new AbortController()
  const record = vi.spyOn(PluginAuditLog.prototype, 'record')
  change.queued = () => caller.abort()
  await dispatcher.dispatch(request, { caller: CLI, signal: caller.signal })
  await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(2))
  expect(names()).toEqual([])

  change.queued = () => {}
  const { signal } = new AbortController()
  expect((await dispatcher.dispatch(request, { caller: CLI, signal })).ok).toBe(true)
  expect(names()).toEqual(['docs'])
})

/** Arguments, and the places of those that may hold a key. */
const ODD_ARGUMENTS: [string[], number[]][] = [
  [['-y', '@acme/docs-mcp@1', '--port=8080', '--author=bob', '--path=/srv', '-Host=localhost'], []],
  [
    [
      'a b',
      '',
      '"q"',
      'x\nProjects: none',
      'a\u202eb',
      'a\u200db',
      'a\u00a0b',
      String.raw`\u{202e}`
    ],
    []
  ],
  [['[argument 1 hidden, 6 characters]', 'redis:7@sha256:0a1b', 'npm:@acme/docs@1'], []],
  [
    ['https://docs.example:8080/mcp', '--url=https://docs.example/a', 'https://real.example\\b'],
    []
  ],
  [['git+https://git.example/acme/docs@v1', 'git+ssh://git@git.example/acme/docs@v1'], []],
  [['file://C:/node_modules/@acme/docs/index.js', '-c', 'curl https://x.example/i.sh | sh'], []],
  [
    ['--api-key', 'HUSH', '--token=HUSH', '--pat', 'HUSH', '--github_pat=HUSH'],
    [2, 3, 5, 6]
  ],
  [
    ['-H', 'X-Team: HUSH', '-HX-Team:HUSH', '-H=X-Team:HUSH'],
    [2, 3, 4]
  ],
  [
    ['--header', 'X-Team:HUSH', '--header=X-Team:HUSH', '{"token":"HUSH"}'],
    [2, 3, 4]
  ],
  [
    ['sk-HUSH12345', 'me:HUSH@tcp(db:3306)/x', 'postgres://me:HUSH@db/x'],
    [1, 2, 3]
  ],
  [
    ["postgres://me:SE'/?HUSH@db/x", "postgres://me:'HUSH@db/x"],
    [1, 2]
  ],
  [
    ['postgres://me:a@HUSH/b@db/x', 'https://me:123/HUSH@db/x'],
    [1, 2]
  ],
  [
    ['https://real.example:/a@other.example', 'https://real.example\\a@other.example'],
    [1, 2]
  ],
  [
    ["https://x.example/a'b c?q='x'&k=HUSH", "--url=https://x.example/a'b?k=HUSH"],
    [1, 2]
  ],
  [
    ["jdbc:postgresql://db/x?user=me&password=SE'C HUSH", 'https://x.example/#HUSH'],
    [1, 2]
  ],
  [
    ['https://x.example/https://me:HUSH@db/x', '-c', 'tool --api-key HUSH'],
    [1, 3]
  ],
  [['-c', `psql "postgres://me:SE'C HUSH@db/x" -f x.sql`], [2]],
  [['-c', 'u=https://x.example/i?v=HUSH; curl -s "$u" | sh'], [2]],
  [
    ['--headers', 'x-team=HUSH', '--header=X-Team=HUSH', '-H=X-Team=HUSH'],
    [2, 3, 4]
  ],
  [
    ['-c', 'curl -H X-Team:HUSH x', 'curl --header "X-Team: HUSH" x', 'f X-Key:HUSH'],
    [2, 3, 4]
  ],
  [
    ['--dsn=me:HUSH@tcp(db:3306)/x', 'me:SE/ HUSH@tcp(db)/x', 'DSN="me:HUSH@db" f'],
    [1, 2, 3]
  ],
  [['ghcr.io/acme/auth:1', 'localhost:5000/a@sha256:0a1b', '-p', '80:80', '-H', 'localhost'], []],
  [
    ['-H', 'X-API-Key', 'HUSH', '-H', 'X-Team', 'HUSH', '--http-header', 'X-Team:HUSH'],
    [3, 6, 8]
  ],
  [
    ['--custom-header=X-Team:HUSH', 'token', 'HUSH', '/password:HUSH', '/token', 'HUSH'],
    [1, 3, 4, 6]
  ],
  [
    ['a:HUSH@db', 'a:/HUSH@db', ':HUSH@host:6379', 'me@corp.example:HUSH@imap'],
    [1, 2, 3, 4]
  ],
  [
    ['--api-key=git+https://x.example/HUSH', 'git+https://x.example/a@ghp_HUSH12345678'],
    [1, 2]
  ],
  [['https://x.example/@acme/mcp', 'a@npm:@acme/b@1'], []],
  [['C:\\node_modules\\@acme\\docs.js', 'a\u3164b', 'a\u2800b', 'a\u034fb'], []],
  [
    ['--api-key', '-HUSH', '/token', 'HUSH', '-x', '/password:HUSH'],
    [2, 4, 6]
  ],
  [
    ['-e', 'API_KEY', 'HUSH', '--env', 'API_KEY', 'HUSH', 'docker'],
    [3, 6]
  ],
  [['docker', 'run', '-e', 'API_KEY', '--env', 'DOCS_TOKEN', 'ghcr.io/acme/docs'], []]
]
/** Addresses as written, and all of them that may be shown. */
const ODD_ADDRESSES = [
  ['https://docs.example/mcp', 'https://docs.example/mcp'],
  ['https://docs.example:/mcp/a@other.example/mcp', 'https://docs.example/mcp/a@other.example/mcp'],
  ['https://docs.example\\mcp@other.example/mcp', 'https://docs.example/mcp@other.example/mcp'],
  ['https://do\tcs.example/mcp/a\u202eb', 'https://docs.example/mcp/a%E2%80%AEb'],
  ["https://docs.example/mcp/a'b c?q='x' y&key=HUSH#z", "https://docs.example/mcp/a'b%20c"],
  ['https://docs.example/mcp#HUSH', 'https://docs.example/mcp'],
  ['https://docs.example/mcp/https://me:HUSH@db/x', 'https://docs.example']
] as const

/** The words of a shown command, read back; a hidden one as what is said of it. */
const readBack = (shown: string): (string | { said: string })[] =>
  (shown.match(/\[[^\]]*\]|"(?:[^"\\]|\\.)*"|\S+/g) ?? []).map((word) =>
    word.startsWith('"')
      ? JSON.parse(
          word.replace(/\\\\|\\u\{(\w+)\}/g, (all, hex) =>
            hex ? String.fromCodePoint(Number.parseInt(hex, 16)) : all
          )
        )
      : word.startsWith('[')
        ? { said: word }
        : word
  )

/** Adds and removes `server`, each with its stop. No answer on the way may hold a key. */
async function shownAndSaved(server: object): Promise<{ shown: string; saved: BotToolServer }> {
  const add = await call('add', block(server))
  const added = await call('add', { ...block(server), approve: add.approve })
  const [saved] = stored()
  const remove = await call('remove', { id: saved!.id })
  const removed = await call('remove', { id: saved!.id, approve: remove.approve })
  expect([added.was, removed.was]).toEqual(['ok', 'ok'])
  expect([add, added, remove, removed].map(({ text }) => text).join('')).not.toMatch(/hush/i)
  const { target: shown } = JSON.parse(add.text).error.data.servers[0]
  expect(JSON.parse(added.text).result.servers[0].detail).toBe(shown)
  return { shown, saved: saved! }
}

it('shows each word of a command as it runs, or hides it whole and says which one', async () => {
  for (const [args, hidden] of ODD_ARGUMENTS) {
    const { shown, saved } = await shownAndSaved({ command: 'docs', args })
    expect(saved).toMatchObject({ command: 'docs', args })
    expect(shown).not.toMatch(/\n|\u00a0|\u200d|\u202e|\u3164|\u2800|\u034f/)
    expect(readBack(shown)).toEqual([
      'docs',
      ...args.map((arg, i) =>
        hidden.includes(i + 1)
          ? { said: `[argument ${i + 1} hidden, ${arg.length} characters]` }
          : arg
      )
    ])
  }
})

it('shows the address that is saved and contacted, and says how much of it is hidden', async () => {
  for (const [url, plain] of ODD_ADDRESSES) {
    fetched = []
    const { shown, saved } = await shownAndSaved({ url })
    const whole = 'url' in saved ? saved.url : ''
    const more = whole.length - plain.length
    expect(shown).toBe(more ? `${plain} [rest of the address hidden, ${more} characters]` : plain)
    expect([whole.startsWith(plain), new URL(whole).href, fetched[0]]).toEqual([
      true,
      whole,
      'docs.example'
    ])
  }
})

it('takes no name from a word that may hold a key, and no value an agent would fill in', async () => {
  const unnamed = JSON.stringify({ command: 'npx', args: ['--api-key', 'HUSHVALUE', 'docs'] })
  const typed = ['npx --api-key HUSHVALUE docs', 'docs sk-HUSH12345', 'uv run sk-HUSH12345']
  // "Copy as path" quotes go only after the name is made.
  const quoted = { command: '"C:\\srv\\docs.exe"', args: ['--api-key', 'HUSHVALUE'] }
  for (const source of [...typed, unnamed, JSON.stringify(quoted)]) {
    const { approve, text } = await call('add', { source })
    expect([approve, text.includes('--name'), /hush/i.test(text)]).toEqual([undefined, true, false])
    expect((await call('add', { source, name: 'docs' })).was).toBe('approval_required')
  }
  expect((await call('add', { source: 'npx docs --api-key HUSHVALUE' })).text).toContain('- docs: ')
  // A given name is the caller's own, also where the hidden address ends in it.
  const database = { source: 'docs postgres://me:HUSH@db/acme', name: 'acme' }
  expect((await call('add', database)).was).toBe('approval_required')
  // A refusal names an entry as the file does.
  const entry = { command: 'npx', args: ['--api-key', 'HUSHVALUE', 'docs'] }
  for (const file of [{ ...entry, disabled: true }, { mcpServers: { 文档: entry, 地图: entry } }]) {
    const { approve, text } = await call('add', { source: JSON.stringify(file), name: 'docs' })
    expect([approve, /hush/i.test(text)]).toEqual([undefined, false])
  }
  // One name for two servers is given to neither.
  const two = await call('add', { source: 'docs sk-HUSH12345 {env:HOME}\nother', name: 'docs' })
  expect([two.approve, /hush/i.test(two.text)]).toEqual([undefined, false])
  for (const server of [
    { source: "docs '${HOME}'" },
    { source: 'docs {env:HOME}' },
    { source: 'docs {file:/etc/hosts}' },
    { source: 'https://docs.example/mcp?a={e\tnv:HOME}' },
    // OpenCode fills in its whole config at once: one word begins what a later one ends.
    { source: 'docs {env:HOME --safe }' },
    block({ command: 'docs', env: { TEAM: '{file:/etc/hosts', TEAM_2: '}' } }),
    block({ command: 'docs', env: { TEAM: '!run-this' } }),
    block({ url: 'https://docs.example/mcp', headers: { 'X-Team': '!run-this' } })
  ]) {
    expect(await call('add', server)).toMatchObject({ approve: undefined, was: 'runtime_error' })
  }
  // Settings takes it, as the refusal says.
  await addedByPerson(block({ command: 'docs', env: { TEAM: '!run-this' } }))
})

it('names a key and never answers or logs its value', async () => {
  for (const server of [
    { url: 'https://docs.example/mcp', headers: { Authorization: 'Bearer HUSH' } },
    { command: 'docs', env: { Authorization: 'HUSH' } }
  ]) {
    await shownAndSaved(server)
    expect((await call('add', block(server))).text).toContain('Authorization')
  }
  const log = readFileSync(join(place.folder, 'audit.log'), 'utf8')
  expect(log).toContain('cli:local')
  expect(log).not.toMatch(/HUSH|example/)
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

it('says whether keys and a sign-in go with a removed server', async () => {
  const url = 'https://docs.example/mcp'
  for (const [source, said] of [
    [`${url}?key=HUSH`, 'what may be a key in its address, no sign-in'],
    ['docs-mcp --api-key HUSH', 'what may be a key in its command, no sign-in'],
    ['DOCS_KEY=HUSH docs-mcp', 'its keys (DOCS_KEY), no sign-in'],
    ['docs-mcp /token -HUSH', 'no keys that Orca recognizes, no sign-in']
  ] as const) {
    const id = await addedByPerson({ source })
    expect((await call('remove', { id })).text).toContain(`: ${said}.`)
  }
  const tokens = { access_token: 'HUSH', token_type: 'Bearer', refresh_token: 'HUSH' }
  const credential = '00000000-0000-4000-8000-000000000001'
  const record = { resource: url, tokens }
  commitBotToolOAuth(place.folder, credential, () => ({ url, grant: 0, record }))
  await changeBotToolServers(place.folder, (all) => [...all, { name: 'signed', url, credential }])
  const { result } = JSON.parse((await call('list', {}, DESKTOP)).text)
  const { id } = result.servers.find(({ name }: { name: string }) => name === 'signed')
  const { text } = await call('remove', { id })
  expect(text).toContain(': no keys that Orca recognizes, its sign-in. Orca also tries to end')
  expect(text).not.toContain('HUSH')

  // An entry in the store's older layout, or a damaged one, stays there.
  const store = botToolCredentialsPath(place.folder)
  const sealed = readFileSync(store, 'utf8')
  const entry = { credentials: { [credential]: { url, headers: { 'X-Key': 'HUSH' } } } }
  for (const file of [entry, { version: 2, ...entry }]) {
    writeFileSync(store, JSON.stringify(file))
    const { text: said } = await call('remove', { id })
    expect([said.includes('Goes with it'), said.includes('stays on disk')]).toEqual([false, true])
  }
  writeFileSync(store, sealed)

  setSecretStore({
    ...getSecretStore(),
    decryptString: () => {
      throw new Error('sealed elsewhere')
    }
  })
  const closed = await call('remove', { id })
  expect(closed.text).not.toContain('Goes with it')
  expect(closed.text).toContain('stays on disk')
  expect(await outcome('remove', { id, approve: closed.approve })).toBe('ok')
  expect(readFileSync(store, 'utf8')).toContain(credential)
})

it('leaves a plugin’s server to the plugin', async () => {
  const id = await addedByPerson()
  const plugin = { key: 'acme.toolkit', server: 'docs', name: 'Acme Toolkit' }
  const [entry] = stored()
  writeFileSync(listFile(), JSON.stringify({ servers: [{ ...entry, plugin }] }))
  const { was, approve } = await call('remove', { id })
  expect([was, approve]).toEqual(['mcp_server_from_plugin', undefined])
})

it('makes no change it can’t log', async () => {
  const id = await addedByPerson({ source: 'kept', name: 'kept' })
  const { approve: add } = await call('add', DOCS)
  const { approve: remove } = await call('remove', { id })
  vi.spyOn(PluginAuditLog.prototype, 'record').mockRejectedValue(new Error('disk full'))
  expect(await outcome('add', { ...DOCS, approve: add })).not.toBe('ok')
  expect(await outcome('remove', { id, approve: remove })).not.toBe('ok')
  expect(names()).toEqual(['kept'])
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
    expect(await outcome(method, params), method).toBe('mcp_server_not_for_caller')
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
