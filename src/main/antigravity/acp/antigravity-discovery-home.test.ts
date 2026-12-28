import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { CommandDiscoveryChild } from '../../acp/discovery/testing/acp-command-discovery.test-fixture'
import { antigravityAgySignIn } from '../chat/antigravity-chat-route'
import * as fileCredentials from '../credentials/native-file-credentials'
import * as linuxCredentials from '../credentials/native-linux-credentials'
import { agyDiscoveryFolder, agyDiscoveryHomeArgs } from './agy-discovery-home'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { checkAntigravityHostAcp, forgetAntigravityHostAcpChecks } from './antigravity-host-acp'

vi.mock('../login/agy-credential-presence', () => ({
  agyCredentialPresence: async (home: string) =>
    existsSync(join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'))
      ? 'present'
      : 'absent'
}))
vi.mock('../accounts/native-account-launch', () => ({
  restoreSelectedAntigravityAccount: async () => undefined
}))
vi.mock('../chat/antigravity-chat-api-key-store', () => ({
  readAntigravityChatApiKey: async () => null
}))

const observedLaunches: ProviderProcessLaunch[] = []
const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  observedLaunches.splice(0)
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
  observedLaunches.push(launch)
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
    const hasToken =
      existsSync(join(data, 'antigravity-oauth-token')) ||
      (launch.env?.AGY_UNIFIED_LOGIN === '1' &&
        existsSync(join(data, 'antigravity-oauth-token-unified')))
    if (hasToken || hasConfigGateway) {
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

vi.mock('../../acp/process/acp-agent-connection', () => ({ createAcpAgentConnection: connect }))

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

it('passes AGY_UNIFIED_LOGIN=1 when probing a host with an active unified session flag', async () => {
  const host = fakeHost()
  rmSync(host.login)
  const data = join(host.home, 'antigravity-cli')
  writeFileSync(join(data, 'antigravity-oauth-token-unified'), '{"unified":true}')
  writeFileSync(join(data, 'antigravity-oauth-token-unified-session'), '')
  const env: Record<string, string> = { ...host.env, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }
  expect(
    await checkAntigravityHostAcp(
      {
        command: process.execPath,
        env,
        envToDelete: [],
        homePath: host.root,
        stateDirectory: host.root
      },
      { sessions: true }
    )
  ).toBe('ready')
  expect(observedLaunches.at(-1)?.env?.AGY_UNIFIED_LOGIN).toBe('1')
  expect(env.AGY_UNIFIED_LOGIN).toBeUndefined()
})

it('uses Linux Secret-Service fallback app-data unified marker for token copy and AGY_UNIFIED_LOGIN=1', async () => {
  const host = fakeHost()
  const data = join(host.home, 'antigravity-cli')
  writeFileSync(join(data, 'antigravity-oauth-token-unified'), '{"unified":true}')
  writeFileSync(join(data, 'antigravity-oauth-token-unified-session'), '')

  vi.stubEnv('AGY_UNIFIED_LOGIN', '')
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  vi.spyOn(fileCredentials, 'antigravityUsesFileStoreAsync').mockResolvedValue(false)
  vi.spyOn(linuxCredentials, 'readAntigravityLinuxCredential').mockResolvedValue(null)

  // Even when a stale legacy token also exists, Linux fallback selects unified and writes its flag.
  const folder = await agyDiscoveryFolder(host.root)
  const reportedSlots: string[] = []
  try {
    const args = await agyDiscoveryHomeArgs(folder.path, host.home, {
      env: host.env,
      onSlot: (slot) => reportedSlots.push(slot)
    })
    const discoveryData = join(args[args.indexOf('--gemini-dir') + 1], 'antigravity-cli')
    expect(reportedSlots).toEqual(['unified'])
    expect(existsSync(join(discoveryData, 'antigravity-oauth-token-unified'))).toBe(true)
    expect(existsSync(join(discoveryData, 'antigravity-oauth-token-unified-session'))).toBe(true)
    expect(existsSync(join(discoveryData, 'antigravity-oauth-token'))).toBe(false)
  } finally {
    await folder.remove()
  }

  // End-to-end probe (initializeAntigravityAcp) without legacy token must pass AGY_UNIFIED_LOGIN=1.
  rmSync(host.login)
  const env: Record<string, string> = { ...host.env }
  expect(
    await checkAntigravityHostAcp(
      {
        command: process.execPath,
        env,
        envToDelete: [],
        homePath: host.root,
        stateDirectory: host.root
      },
      { sessions: true }
    )
  ).toBe('ready')
  expect(observedLaunches.at(-1)?.env?.AGY_UNIFIED_LOGIN).toBe('1')
  expect(env.AGY_UNIFIED_LOGIN).toBeUndefined()
})
