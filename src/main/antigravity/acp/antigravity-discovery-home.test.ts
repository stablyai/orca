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
import { agyDiscoveryFolder, agyDiscoveryHomeArgs } from './agy-discovery-home'
import {
  ANTIGRAVITY_LEGACY_TOKEN_FILE,
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  ANTIGRAVITY_UNIFIED_TOKEN_FILE
} from '../credentials/native-credential-slot'
import * as fileCredentials from '../credentials/native-file-credentials'
import * as linuxCredentials from '../credentials/native-linux-credentials'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { checkAntigravityHostAcp, forgetAntigravityHostAcpChecks } from './antigravity-host-acp'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import { parseAgyInstalledModels } from './agy-session-model-discovery'
import { antigravityLaunchModelIsListed } from '../../runtime/agent-session/model-catalog/antigravity-listed-efforts'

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

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  forgetAntigravityHostAcpChecks()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

it('lists the installed agy catalog instead of the disposable ACP session list', () => {
  const listing = ANTIGRAVITY_LAUNCH_SPEC.modelDiscovery
  expect(listing.kind).toBe('session')
  if (listing.kind !== 'session') {
    return
  }
  expect(listing.sessionFreeModelListing?.args).toEqual(['--output-format', 'json', 'models'])
  const models = parseAgyInstalledModels(
    JSON.stringify({
      command: {
        data: {
          models: [
            { id: 'gemini-helium-high', label: 'Gemini Helium (High)' },
            { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' }
          ]
        }
      }
    })
  )
  expect(models).toEqual([
    { id: 'gemini-helium-high', label: 'Gemini Helium (High)', isDefault: false, efforts: [] },
    {
      id: 'gemini-4-hydrogen-high',
      label: 'Gemini 4 Hydrogen (High)',
      isDefault: false,
      efforts: []
    }
  ])
  expect(antigravityLaunchModelIsListed('gemini-helium-high', models)).toBe(true)
  expect(antigravityLaunchModelIsListed('gemini-missing-high', models)).toBe(false)
})

it('passes a selected chat model on the agy launch line', () => {
  expect(ANTIGRAVITY_LAUNCH_SPEC.launchesWithModel).toBe(true)
  expect(
    ANTIGRAVITY_LAUNCH_SPEC.args({
      fullAccess: false,
      pluginDirs: [],
      model: 'gemini-helium-high'
    })
  ).toEqual(['acp', '--model', 'gemini-helium-high'])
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

it.skipIf(process.platform === 'win32')(
  'stages the Linux fallback unified token and marker in discovery home, and keeps answering on locked keyring',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-agy-discovery-linux-'))
    roots.push(root)
    const sourceHome = join(root, '.gemini')
    const appData = join(sourceHome, 'antigravity-cli')
    const cacheDir = join(appData, 'cache')
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
    const unifiedBody = '{"account":"linux-unified","unified":true}'
    const markerPath = join(cacheDir, 'antigravity-keyring-unavailable')
    writeFileSync(join(appData, ANTIGRAVITY_UNIFIED_TOKEN_FILE), unifiedBody, { mode: 0o600 })
    writeFileSync(join(appData, ANTIGRAVITY_UNIFIED_SESSION_FILE), '', { mode: 0o600 })
    writeFileSync(markerPath, '', { mode: 0o600 })

    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    vi.spyOn(fileCredentials, 'antigravityUsesFileStoreAsync').mockResolvedValue(false)
    const linuxSpy = vi
      .spyOn(linuxCredentials, 'readAntigravityLinuxCredential')
      .mockResolvedValue(null)

    const fallbackFolder = join(root, 'probe-fallback')
    await agyDiscoveryHomeArgs(fallbackFolder, sourceHome, { env: {}, userHome: root })
    const stagedFallback = join(fallbackFolder, 'agy-home', 'antigravity-cli')
    expect(readFileSync(join(stagedFallback, ANTIGRAVITY_UNIFIED_TOKEN_FILE), 'utf8')).toBe(
      unifiedBody
    )
    expect(existsSync(join(stagedFallback, ANTIGRAVITY_UNIFIED_SESSION_FILE))).toBe(true)
    expect(linuxSpy).not.toHaveBeenCalled()

    rmSync(markerPath)
    const absentFolder = join(root, 'probe-absent')
    await agyDiscoveryHomeArgs(absentFolder, sourceHome, { env: {}, userHome: root })
    const stagedAbsent = join(absentFolder, 'agy-home', 'antigravity-cli')
    expect(readFileSync(join(stagedAbsent, ANTIGRAVITY_UNIFIED_TOKEN_FILE), 'utf8')).toBe(
      unifiedBody
    )
    expect(existsSync(join(stagedAbsent, ANTIGRAVITY_UNIFIED_SESSION_FILE))).toBe(true)

    linuxSpy.mockRejectedValue(
      new linuxCredentials.AntigravityKeyringToolMissingError('secret-tool', 'missing')
    )
    const unknownFolder = join(root, 'probe-unknown')
    await agyDiscoveryHomeArgs(unknownFolder, sourceHome, { env: {}, userHome: root })
    const stagedUnknown = join(unknownFolder, 'agy-home', 'antigravity-cli')
    expect(existsSync(join(stagedUnknown, ANTIGRAVITY_UNIFIED_TOKEN_FILE))).toBe(false)
    expect(existsSync(join(stagedUnknown, ANTIGRAVITY_UNIFIED_SESSION_FILE))).toBe(false)

    // A locked keyring must not break discovery; it falls back to agy's own active slot.
    const legacyBody = '{"account":"linux-legacy"}'
    writeFileSync(join(appData, ANTIGRAVITY_LEGACY_TOKEN_FILE), legacyBody, { mode: 0o600 })
    linuxSpy.mockRejectedValue(new Error('Your Linux keyring is locked'))

    const lockedFolder = join(root, 'probe-locked')
    await agyDiscoveryHomeArgs(lockedFolder, sourceHome, { env: {}, userHome: root })
    const stagedLocked = join(lockedFolder, 'agy-home', 'antigravity-cli')
    expect(readFileSync(join(stagedLocked, ANTIGRAVITY_LEGACY_TOKEN_FILE), 'utf8')).toBe(legacyBody)
    expect(existsSync(join(stagedLocked, ANTIGRAVITY_UNIFIED_SESSION_FILE))).toBe(false)
  }
)
