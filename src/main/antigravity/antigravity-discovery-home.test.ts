import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { CommandDiscoveryChild } from '../acp/discovery/testing/acp-command-discovery.test-fixture'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import { AcpAtRestCommandCatalog } from '../acp/discovery/acp-at-rest-commands'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { antigravityAgySignIn } from './antigravity-chat-route'
import { agyDiscoveryFolder, agyDiscoveryHomeArgs } from './agy-discovery-home'
import { antigravityAgyOrcaAccountHome } from './antigravity-agy-orca-home'
import type { AntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { AGY_HOME_SKILL_FOLDERS, linkAntigravityUserSkills } from './antigravity-chat-user-skills'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import type { ProviderProcessLaunch } from '../provider-process/provider-process-launch'
import {
  agentModelCatalogEntryWithSuccess,
  type AgentModelCatalogEntry
} from '../native-chat/agent-model-catalog/agent-model-catalog-entry'
import {
  antigravityHostAccountHome,
  checkAntigravityHostAcp,
  forgetAntigravityHostAcpChecks
} from './antigravity-host-acp'

vi.mock('./agy-credential-presence', () => ({
  agyCredentialPresence: async (home: string) =>
    existsSync(join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'))
      ? 'present'
      : 'absent'
}))
vi.mock('./native-account-launch', () => ({
  restoreSelectedAntigravityAccount: async () => undefined
}))
vi.mock('./antigravity-chat-api-key-store', () => ({ readAntigravityChatApiKey: async () => null }))

const roots: string[] = []
afterEach(() => {
  forgetAntigravityHostAcpChecks()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function fakeHost() {
  const root = mkdtempSync(join(tmpdir(), 'orca-agy-discovery-'))
  roots.push(root)
  const home = join(root, '.gemini')
  const data = join(home, 'antigravity-cli')
  mkdirSync(join(data, 'conversations'), { recursive: true })
  const step = join(data, 'conversations', 'pending')
  writeFileSync(step, 'RUNNING')
  const login = join(data, 'antigravity-oauth-token')
  writeFileSync(login, '{"account":"test"}')
  return { root, home, step, login, env: { HOME: root, USERPROFILE: root } }
}

function connect(launch: ProviderProcessLaunch) {
  const flag = (name: string) => {
    const i = launch.args.indexOf(name)
    return i === -1 ? undefined : launch.args[i + 1]
  }
  const home = flag('--gemini-dir') ?? join(launch.env!.HOME, '.gemini')
  const data = join(home, flag('--app-data-dir') ?? 'antigravity-cli')
  // agy's startup recovers a pending step anywhere in the selected conversation store (#51767).
  const pending = join(data, 'conversations', 'pending')
  if (existsSync(pending)) {
    writeFileSync(pending, 'CANCELED')
  }
  const child = new CommandDiscoveryChild(launch, {})
  child.agent.on('initialize', (frame) =>
    child.agent.reply(frame, {
      protocolVersion: 1,
      agentInfo: { name: 'Antigravity ACP Server', version: '1.5.17' },
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { list: {}, resume: {} },
        _meta: { antigravity: { systemPrompt: { append: true } } }
      }
    })
  )
  child.agent.on('session/list', (frame) => {
    const configPath = join(home, 'config', 'config.json')
    const hasConfigGateway =
      existsSync(configPath) && Boolean(JSON.parse(readFileSync(configPath, 'utf8')).gateway?.url)
    if (existsSync(join(data, 'antigravity-oauth-token')) || hasConfigGateway) {
      child.agent.reply(frame, { sessions: [] })
    } else {
      child.agent.fail(frame, -32000, 'Authentication required')
    }
  })
  child.agent.on('session/new', (frame) => {
    const sessionId = 'listing'
    const key =
      existsSync(join(data, 'settings.json')) &&
      JSON.parse(readFileSync(join(data, 'settings.json'), 'utf8')).auth?.type === 'gemini-api-key'
    if (
      !(key && launch.env?.GEMINI_API_KEY) &&
      !existsSync(join(data, 'antigravity-oauth-token'))
    ) {
      child.agent.fail(frame, -32000, 'Authentication required')
      return
    }
    const commands = existsSync(join(home, 'config', 'skills', 'review', 'SKILL.md'))
      ? [{ name: 'review', description: 'Review' }]
      : []
    child.agent.notify('session/update', {
      sessionId,
      update: {
        sessionUpdate: 'available_commands_update',
        availableCommands: commands
      }
    })
    const modelId = key ? 'key-model' : 'google-model'
    child.agent.reply(frame, {
      sessionId,
      models: { currentModelId: modelId, availableModels: [{ modelId, name: modelId }] }
    })
  })
  return child
}

vi.mock('../acp/process/acp-agent-connection', () => ({ createAcpAgentConnection: connect }))

it('checks compatibility and the current login without recovering an unrelated live turn', async () => {
  const host = fakeHost()
  const command = join(host.root, 'fake-agy')
  writeFileSync(command, 'binary')
  const input = {
    command,
    homePath: host.root,
    stateDirectory: host.root,
    env: host.env,
    envToDelete: []
  }
  expect(await checkAntigravityHostAcp(input, { sessions: false })).toBe('ready')
  // The shell home used to locate the binary can differ from agy's USERPROFILE on Windows.
  expect(
    await antigravityAgySignIn({
      ...input,
      homePath: join(host.root, 'shell'),
      settings: {},
      startsProgram: true
    })
  ).toBe('signedIn')
  rmSync(host.login)
  forgetAntigravityHostAcpChecks()
  expect(await checkAntigravityHostAcp(input, { sessions: true })).toBe('signedOut')
  expect(await checkAntigravityHostAcp(input, { sessions: false, start: false })).toBe('ready')
  writeFileSync(command, 'replacement binary')
  expect(await checkAntigravityHostAcp(input, { sessions: false, start: false })).toBe('unanswered')
  expect(readFileSync(host.step, 'utf8')).toBe('RUNNING')
})

it('reads a resting chat’s slash commands without recovering turns in the host conversation store', async () => {
  const host = fakeHost()
  const skill = join(host.home, 'config', 'skills', 'review')
  mkdirSync(skill, { recursive: true })
  writeFileSync(join(skill, 'SKILL.md'), 'Review')
  const catalog = new AcpAtRestCommandCatalog(ANTIGRAVITY_LAUNCH_SPEC, {
    dataDirectory: host.root,
    resolveEnvironment: async () => host.env,
    resolveWorkspacePath: async () => host.root,
    resolveCommand: () => process.execPath,
    isWindowsProcessStartTimeAvailable: () => true,
    probeVersion: async () => ({ version: '1.5.17' }),
    connect
  })
  const record = agentSessionRecordFixture({
    sessionId: 'resting',
    provider: 'antigravity',
    // Host agy follows the launch HOME, even when an older record pins a different one.
    accountHome: { variable: 'GEMINI_HOME', path: join(host.root, 'previous', '.gemini') },
    providerHandleChain: [
      {
        linkId: 'started',
        handle: { transport: 'acp', agent: 'antigravity', nativeId: 'previous-chat' },
        origin: 'created',
        mintedAtFence: 1,
        observedAt: 1
      }
    ]
  })
  try {
    expect(await catalog.settled(record, 9000, true)).toMatchObject([{ name: 'review' }])
    expect(readFileSync(host.step, 'utf8')).toBe('RUNNING')
  } finally {
    await catalog.closeAll()
  }
})

it('lists API-key models without recovering turns in the Orca chat home', async () => {
  const host = fakeHost()
  const home = join(host.root, 'antigravity-agy-chat')
  const store = join(home, 'antigravity-acp', 'conversations')
  mkdirSync(store, { recursive: true })
  const pending = join(store, 'pending')
  writeFileSync(pending, 'RUNNING')
  const opened = Promise.withResolvers<CommandDiscoveryChild>()
  const probe = createAcpModelCatalogProbe(ANTIGRAVITY_LAUNCH_SPEC, {
    dataDirectory: host.root,
    homePath: host.root,
    resolveEnvironment: async () => ({ ...host.env, GEMINI_API_KEY: 'test-key' }),
    resolveCommandSettings: () => ({ antigravityChatAuth: { method: 'gemini-api-key' } }),
    resolveCommand: () => process.execPath,
    probeVersion: async () => ({ version: '1.5.17' }),
    connectSession: (launch) => {
      const child = connect(launch)
      child.proveClose = async () => false
      opened.resolve(child)
      return child
    }
  })
  expect(await probe({ variable: 'GEMINI_HOME', path: home })).toMatchObject({
    models: [{ id: 'key-model' }]
  })
  expect(readFileSync(pending, 'utf8')).toBe('RUNNING')
  const child = await opened.promise
  const args = child.launch.args
  const temporary = args[args.indexOf('--gemini-dir') + 1]!
  try {
    expect(existsSync(temporary)).toBe(true)
  } finally {
    child.exit()
  }
  await vi.waitFor(() => expect(existsSync(temporary)).toBe(false))
})

it('reports the host settings.json model as the configured default of a Google listing', async () => {
  const host = fakeHost()
  writeFileSync(join(host.home, 'antigravity-cli', 'settings.json'), '{"model":"google-model"}')
  const opened = Promise.withResolvers<CommandDiscoveryChild>()
  const probe = createAcpModelCatalogProbe(ANTIGRAVITY_LAUNCH_SPEC, {
    dataDirectory: host.root,
    homePath: host.root,
    resolveEnvironment: async () => host.env,
    resolveCommand: () => process.execPath,
    probeVersion: async () => ({ version: '1.5.17' }),
    connectSession: (launch) => {
      const child = connect(launch)
      child.proveClose = async () => false
      opened.resolve(child)
      return child
    }
  })
  expect(await probe(antigravityHostAccountHome(host.root))).toMatchObject({
    models: [{ id: 'google-model' }],
    configured: { model: 'google-model' }
  })
  ;(await opened.promise).exit()
})

it('drops a settings.json model removed since the last listing from the configured default', async () => {
  const host = fakeHost()
  const settings = join(host.home, 'antigravity-cli', 'settings.json')
  const children: CommandDiscoveryChild[] = []
  const probe = createAcpModelCatalogProbe(ANTIGRAVITY_LAUNCH_SPEC, {
    dataDirectory: host.root,
    homePath: host.root,
    resolveEnvironment: async () => host.env,
    resolveCommand: () => process.execPath,
    probeVersion: async () => ({ version: '1.5.17' }),
    connectSession: (launch) => {
      const child = connect(launch)
      child.proveClose = async () => false
      // agy opens on its built-in default and lists the settings model beside it.
      child.agent.on('session/new', (frame) =>
        child.agent.reply(frame, {
          sessionId: 'listing',
          models: {
            currentModelId: 'google-model',
            availableModels: [
              { modelId: 'google-model', name: 'google-model' },
              { modelId: 'pro-model', name: 'pro-model' }
            ]
          }
        })
      )
      children.push(child)
      return child
    }
  })
  const identity = { agent: 'antigravity', fingerprint: 'agy' }
  const home = antigravityHostAccountHome(host.root)
  let probedAt = 1_800_000_000_000
  const list = async (previous?: AgentModelCatalogEntry) => {
    const success = await probe(home)
    probedAt += 60_000
    return agentModelCatalogEntryWithSuccess(previous, identity, success, 'discovery', probedAt)!
  }

  writeFileSync(settings, '{"model":"pro-model"}')
  const configured = await list()
  expect(configured.configured?.modelId).toBe('pro-model')

  writeFileSync(settings, '{}')
  expect((await list(configured)).configured?.modelId).toBe('google-model')
  for (const child of children) {
    child.exit()
  }
})

it('reports and stamps the host settings.json model for Enterprise Orca-home listings, not API-key ones', async () => {
  const host = fakeHost()
  const settings = join(host.home, 'antigravity-cli', 'settings.json')
  const children: CommandDiscoveryChild[] = []
  let auth: AntigravityChatAuthConfig = {
    method: 'oauth-business',
    gcpProject: 'enterprise-proj',
    gcpLocation: 'us-central1'
  }
  const probe = createAcpModelCatalogProbe(ANTIGRAVITY_LAUNCH_SPEC, {
    dataDirectory: host.root,
    homePath: host.root,
    resolveEnvironment: async () => ({ ...host.env, GEMINI_API_KEY: 'test-key' }),
    resolveCommandSettings: () => ({ antigravityChatAuth: auth }),
    resolveCommand: () => process.execPath,
    probeVersion: async () => ({ version: '1.5.17' }),
    connectSession: (launch) => {
      const child = connect(launch)
      child.proveClose = async () => false
      child.agent.on('session/new', (frame) => {
        const currentModelId = auth.method === 'gemini-api-key' ? 'key-model' : 'google-model'
        child.agent.reply(frame, {
          sessionId: 'listing',
          models: {
            currentModelId,
            availableModels: [
              { modelId: currentModelId, name: currentModelId },
              { modelId: 'pro-model', name: 'pro-model' }
            ]
          }
        })
      })
      children.push(child)
      return child
    }
  })
  const identity = { agent: 'antigravity', fingerprint: 'agy-orca' }
  const home = antigravityAgyOrcaAccountHome(host.root)

  writeFileSync(settings, '{"model":"pro-model"}')
  const stampBefore = (await probe.resolve!(home, '')).inputStamp
  const enterprise = agentModelCatalogEntryWithSuccess(
    undefined,
    identity,
    await probe(home),
    'discovery',
    1_800_000_000_000
  )!
  expect(enterprise.configured?.modelId).toBe('pro-model')

  writeFileSync(settings, '{"model":"google-model"}')
  const stampAfter = (await probe.resolve!(home, '')).inputStamp
  expect(stampAfter).not.toBe(stampBefore)

  writeFileSync(settings, '{"model":"pro-model"}')
  auth = { method: 'gemini-api-key' }
  const keyed = agentModelCatalogEntryWithSuccess(
    enterprise,
    identity,
    await probe(home),
    'discovery',
    1_800_000_060_000
  )!
  expect(keyed.configured?.modelId).toBe('key-model')
  for (const child of children) {
    child.exit()
  }
})

it('shares only the skill directories and keeps agy config migrations in each probe', async () => {
  const host = fakeHost()
  const orca = join(host.root, 'antigravity-agy-chat')
  for (const skills of ['skills', join('config', 'skills'), join('antigravity-cli', 'skills')]) {
    mkdirSync(join(host.home, skills), { recursive: true })
  }
  await linkAntigravityUserSkills(orca, host.root, process.platform, AGY_HOME_SKILL_FOLDERS)
  for (const [source, appData] of [
    [host.home, 'antigravity-cli'],
    [orca, 'antigravity-acp']
  ] as const) {
    const config = join(source, 'config')
    const privateFiles = ['hooks.json', 'mcp_config.json', '.migrated']
    for (const name of privateFiles) {
      writeFileSync(join(config, name), 'original')
    }
    mkdirSync(join(config, 'projects'))
    const folder = mkdtempSync(join(host.root, 'probe-'))
    const [, home] = await agyDiscoveryHomeArgs(folder, source)
    for (const skills of ['skills', join('config', 'skills'), join(appData, 'skills')]) {
      expect(realpathSync(join(home!, skills))).toBe(realpathSync(join(source, skills)))
    }
    const exposed = [...privateFiles, 'projects'].filter((name) =>
      existsSync(join(home!, 'config', name))
    )
    writeFileSync(join(home!, 'config', '.migrated'), 'probe migration')
    expect({ exposed, sourceMarker: readFileSync(join(config, '.migrated'), 'utf8') }).toEqual({
      exposed: [],
      sourceMarker: 'original'
    })
  }
})

it('preserves other ACP arguments when replacing the home of a listing', async () => {
  const host = fakeHost()
  const folder = mkdtempSync(join(host.root, 'probe-'))
  const discovery = ANTIGRAVITY_LAUNCH_SPEC.modelDiscovery
  const result = await discovery.argsInSessionFolder!(
    folder,
    [
      'acp',
      '--process-per-session',
      '--gemini-dir',
      host.home,
      '-gemini_dir',
      host.home,
      '--app-data-dir=antigravity-cli',
      '--app_data_dir=antigravity-cli',
      '--',
      'operand'
    ],
    host.env
  )
  expect(result).toEqual([
    'acp',
    '--process-per-session',
    '--gemini-dir',
    join(folder, 'agy-home'),
    '--app-data-dir',
    'antigravity-cli',
    '--',
    'operand'
  ])
})

it('preserves another host’s in-flight probe under the same profile', async () => {
  const host = fakeHost()
  const own = await agyDiscoveryFolder(host.root)
  const peer = mkdtempSync(join(dirname(own.path), `run-${process.ppid}-`))
  await own.remove()
  const state = join(peer, 'active')
  writeFileSync(state, 'in use')
  utimesSync(peer, 1, 1)
  expect(
    await checkAntigravityHostAcp(
      {
        command: process.execPath,
        env: host.env,
        envToDelete: [],
        homePath: host.root,
        stateDirectory: host.root
      },
      { sessions: true }
    )
  ).toBe('ready')
  expect(existsSync(state)).toBe(true)
})

it('copies ~/.gemini/config/config.json into personal discovery homes only and detects gateway sign-in', async () => {
  const host = fakeHost()
  rmSync(host.login)
  const command = join(host.root, 'fake-agy')
  writeFileSync(command, 'binary')
  mkdirSync(join(host.home, 'config'), { recursive: true })
  writeFileSync(
    join(host.home, 'config', 'config.json'),
    JSON.stringify({ gateway: { url: 'http://127.0.0.1:4000' } })
  )
  // Personal home discovery copies config.json so agy acp sees the user's gateway without OAuth.
  expect(
    await antigravityAgySignIn({
      command,
      homePath: host.root,
      stateDirectory: host.root,
      env: host.env,
      envToDelete: [],
      settings: {},
      startsProgram: true
    })
  ).toBe('signedIn')

  // Enterprise probes must not copy ~/.gemini/config/config.json and must not share personal gateway cache.
  expect(
    await checkAntigravityHostAcp(
      {
        command,
        homePath: host.root,
        stateDirectory: host.root,
        env: host.env,
        envToDelete: []
      },
      { sessions: true, includeUserGatewayConfig: false }
    )
  ).toBe('signedOut')

  // Orca-owned homes do not inherit config/config.json by default, but personal Orca-home discovery opts in.
  const orca = join(host.root, 'antigravity-agy-chat')
  mkdirSync(join(orca, 'config'), { recursive: true })
  writeFileSync(
    join(orca, 'config', 'config.json'),
    JSON.stringify({ gateway: { url: 'http://127.0.0.1:4000' } })
  )
  const folder = mkdtempSync(join(host.root, 'probe-orca-'))
  const [, discoveryHome] = await agyDiscoveryHomeArgs(folder, orca)
  expect(existsSync(join(discoveryHome!, 'config', 'config.json'))).toBe(false)

  const orcaSpec = ANTIGRAVITY_LAUNCH_SPEC.hostBackend.specFor({
    variable: 'GEMINI_HOME',
    path: orca
  })!
  expect(orcaSpec.modelDiscovery.kind).toBe('session')
  if (orcaSpec.modelDiscovery.kind !== 'session') {
    throw new Error('expected session model discovery')
  }
  const personalFolder = mkdtempSync(join(host.root, 'probe-orca-personal-'))
  const personalArgs = await orcaSpec.modelDiscovery.argsInSessionFolder!(
    personalFolder,
    ['acp'],
    host.env,
    { antigravityChatAuth: { method: 'oauth-personal' } }
  )
  const personalDiscovery = personalArgs[personalArgs.indexOf('--gemini-dir') + 1]!
  expect(existsSync(join(personalDiscovery, 'config', 'config.json'))).toBe(true)

  const keyFolder = mkdtempSync(join(host.root, 'probe-host-key-'))
  const keyArgs = await ANTIGRAVITY_LAUNCH_SPEC.modelDiscovery.argsInSessionFolder!(
    keyFolder,
    ['acp'],
    host.env,
    { antigravityChatAuth: { method: 'gemini-api-key' } }
  )
  const keyDiscovery = keyArgs[keyArgs.indexOf('--gemini-dir') + 1]!
  expect(existsSync(join(keyDiscovery, 'config', 'config.json'))).toBe(false)

  // Oversized config/config.json (>1 MiB) fails staging instead of copying unbounded bytes.
  writeFileSync(join(host.home, 'config', 'config.json'), 'x'.repeat(1024 * 1024 + 16))
  const oversizedFolder = mkdtempSync(join(host.root, 'probe-oversized-'))
  await expect(agyDiscoveryHomeArgs(oversizedFolder, host.home)).rejects.toThrow('File too large')
})

it("gives each probe the home's installation_id, seeding a missing one once", async () => {
  const host = fakeHost()
  const homeId = join(host.home, 'antigravity-cli', 'installation_id')
  const probeId = async () => {
    const [, home, , appData] = await agyDiscoveryHomeArgs(
      mkdtempSync(join(host.root, 'probe-')),
      host.home
    )
    return readFileSync(join(home!, appData!, 'installation_id'), 'utf8')
  }
  const first = await probeId()
  expect(readFileSync(homeId, 'utf8')).toBe(first)
  expect(await probeId()).toBe(first)
})

// Permission bits don't stop Windows or root from writing.
it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'gives probes an existing installation_id from a home Orca cannot write to',
  async () => {
    const host = fakeHost()
    const data = join(host.home, 'antigravity-cli')
    const id = '11111111-2222-4333-8444-555555555555'
    writeFileSync(join(data, 'installation_id'), id)
    chmodSync(data, 0o500)
    try {
      const [, home, , appData] = await agyDiscoveryHomeArgs(
        mkdtempSync(join(host.root, 'probe-')),
        host.home
      )
      expect(readFileSync(join(home!, appData!, 'installation_id'), 'utf8')).toBe(id)
    } finally {
      chmodSync(data, 0o700)
    }
  }
)

function unifiedHost() {
  const host = fakeHost()
  const data = join(host.home, 'antigravity-cli')
  writeFileSync(join(data, 'antigravity-oauth-token-unified'), '{"account":"unified"}')
  writeFileSync(join(host.home, 'antigravity-unified-session'), '')
  const staged = async (env: NodeJS.ProcessEnv) => {
    const folder = mkdtempSync(join(host.root, 'probe-'))
    await agyDiscoveryHomeArgs(folder, host.home, { env: { ...host.env, ...env } })
    return readdirSync(join(folder, 'agy-home', 'antigravity-cli'))
      .filter((name) => name.startsWith('antigravity-oauth-token'))
      .sort()
  }
  return { data, staged }
}

it('stages a file-store host’s unified login with its app-data flag, never by the desktop flag', async () => {
  const { data, staged } = unifiedHost()
  const fileStore = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }
  expect(await staged(fileStore)).toEqual(['antigravity-oauth-token'])
  writeFileSync(join(data, 'antigravity-oauth-token-unified-session'), '')
  expect(await staged(fileStore)).toEqual([
    'antigravity-oauth-token-unified',
    'antigravity-oauth-token-unified-session'
  ])
})

// Linux CI hosts without a session bus or in containers are file-store hosts.
it.skipIf(process.platform === 'linux')(
  'stages a keyring host’s unified login by its ~/.gemini flag, with no app-data flag',
  async () => {
    const { data, staged } = unifiedHost()
    writeFileSync(join(data, 'antigravity-oauth-token-unified-session'), '')
    expect(await staged({})).toEqual(['antigravity-oauth-token-unified'])
  }
)

const MARKER_TEST_NOW = Date.UTC(2026, 0, 15, 12, 0, 0)

async function seedMarkerDiscovery(host: ReturnType<typeof fakeHost>, seedStaleTarget = false) {
  const folder = await agyDiscoveryFolder(host.root)
  const targetMarker = join(
    folder.path,
    'agy-home',
    'antigravity-cli',
    'cache',
    'antigravity-keyring-unavailable'
  )
  if (seedStaleTarget) {
    mkdirSync(dirname(targetMarker), { recursive: true })
    writeFileSync(targetMarker, 'stale')
  }
  return { folder, targetMarker }
}

it('copies only active regular keyring-fallback markers with preserved timestamps and clears stale destinations', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(MARKER_TEST_NOW)
  try {
    const host = fakeHost()
    const sourceCache = join(host.home, 'antigravity-cli', 'cache')
    const sourceMarker = join(sourceCache, 'antigravity-keyring-unavailable')
    mkdirSync(sourceCache, { recursive: true })

    // Valid fresh regular marker is copied with its original mtime (including sub-second ms) intact.
    const freshTime = new Date(MARKER_TEST_NOW - 5 * 60_000 - 250)
    writeFileSync(sourceMarker, freshTime.toISOString())
    utimesSync(sourceMarker, freshTime, freshTime)
    const fresh = await seedMarkerDiscovery(host)
    await agyDiscoveryHomeArgs(fresh.folder.path, host.home, { env: host.env })
    expect(existsSync(fresh.targetMarker)).toBe(true)
    expect(Math.trunc(statSync(fresh.targetMarker).mtimeMs)).toBe(
      Math.trunc(statSync(sourceMarker).mtimeMs)
    )

    // Future-dated marker (beyond skew) must not be copied and clears any stale destination marker.
    const futureTime = new Date(MARKER_TEST_NOW + 60_000)
    utimesSync(sourceMarker, futureTime, futureTime)
    const future = await seedMarkerDiscovery(host, true)
    await agyDiscoveryHomeArgs(future.folder.path, host.home, { env: host.env })
    expect(existsSync(future.targetMarker)).toBe(false)

    // Expired marker (>= 1h old) must not be copied and clears any stale destination marker.
    const expiredTime = new Date(MARKER_TEST_NOW - 61 * 60_000)
    utimesSync(sourceMarker, expiredTime, expiredTime)
    const expired = await seedMarkerDiscovery(host, true)
    await agyDiscoveryHomeArgs(expired.folder.path, host.home, { env: host.env })
    expect(existsSync(expired.targetMarker)).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

it.skipIf(process.platform === 'win32')(
  'never dereferences a symlinked fallback marker or follows a destination marker symlink',
  async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(MARKER_TEST_NOW)
    try {
      const host = fakeHost()
      const sourceCache = join(host.home, 'antigravity-cli', 'cache')
      const sourceMarker = join(sourceCache, 'antigravity-keyring-unavailable')
      mkdirSync(sourceCache, { recursive: true })
      const outside = join(host.root, 'outside-marker')
      const outsideTime = new Date(MARKER_TEST_NOW - 60_000)
      writeFileSync(outside, 'outside-original')
      utimesSync(outside, outsideTime, outsideTime)

      // Source symlink must not be copied into the discovery home.
      symlinkSync(outside, sourceMarker)
      const fromLink = await seedMarkerDiscovery(host, true)
      await agyDiscoveryHomeArgs(fromLink.folder.path, host.home, { env: host.env })
      expect(existsSync(fromLink.targetMarker)).toBe(false)

      // Valid source replacing a destination symlink must not overwrite the symlink's target.
      rmSync(sourceMarker)
      const freshTime = new Date(MARKER_TEST_NOW - 5 * 60_000)
      writeFileSync(sourceMarker, 'fresh-marker')
      utimesSync(sourceMarker, freshTime, freshTime)
      const toLink = await seedMarkerDiscovery(host)
      mkdirSync(dirname(toLink.targetMarker), { recursive: true })
      symlinkSync(outside, toLink.targetMarker)
      await agyDiscoveryHomeArgs(toLink.folder.path, host.home, { env: host.env })
      expect(readFileSync(outside, 'utf8')).toBe('outside-original')
      expect(readFileSync(toLink.targetMarker, 'utf8')).toBe('fresh-marker')

      // A symlinked destination cache directory must never be written into or deleted from.
      const outsideCache = join(host.root, 'outside-cache')
      mkdirSync(outsideCache, { recursive: true })
      const outsideCachedMarker = join(outsideCache, 'antigravity-keyring-unavailable')
      writeFileSync(outsideCachedMarker, 'keep-me')
      const redirectedPublish = await seedMarkerDiscovery(host)
      mkdirSync(dirname(dirname(redirectedPublish.targetMarker)), { recursive: true })
      symlinkSync(outsideCache, dirname(redirectedPublish.targetMarker))
      await expect(
        agyDiscoveryHomeArgs(redirectedPublish.folder.path, host.home, { env: host.env })
      ).rejects.toThrow(/symlink/i)
      expect(readFileSync(outsideCachedMarker, 'utf8')).toBe('keep-me')

      rmSync(sourceMarker)
      const redirectedCleanup = await seedMarkerDiscovery(host)
      mkdirSync(dirname(dirname(redirectedCleanup.targetMarker)), { recursive: true })
      symlinkSync(outsideCache, dirname(redirectedCleanup.targetMarker))
      await expect(
        agyDiscoveryHomeArgs(redirectedCleanup.folder.path, host.home, { env: host.env })
      ).rejects.toThrow(/symlink/i)
      expect(readFileSync(outsideCachedMarker, 'utf8')).toBe('keep-me')
    } finally {
      vi.useRealTimers()
    }
  }
)
