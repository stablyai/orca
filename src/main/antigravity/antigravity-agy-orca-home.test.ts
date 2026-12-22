import * as agyGate from '../../shared/shell/launch/agents/agy-shell-function'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  AntigravityChatAuthConfigSchema,
  type AntigravityChatAuthConfig
} from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import {
  ANTIGRAVITY_API_KEY_MISSING,
  ANTIGRAVITY_API_KEY_UNREADABLE,
  ANTIGRAVITY_CLOUD_PROJECT_MISSING
} from '../../shared/agent-accounts/antigravity/antigravity-launch-messages'
import { providerStartupFailureFact } from '../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import type { AgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { credential } from './native-account-test-fixtures'

// The test homes have no selected OS account to restore.
vi.mock('./native-account-launch', () => ({
  restoreSelectedAntigravityAccount: async () => undefined
}))

// By default no key is saved in Orca's store.
const hasSavedKey = vi.hoisted(() => vi.fn(async () => false))
vi.mock('./antigravity-chat-api-key-store', () => ({ hasAntigravityChatApiKey: hasSavedKey }))

const { ANTIGRAVITY_LAUNCH_SPEC } = await import('./antigravity-acp-launch-spec')
const { acpLaunchSpecForAccount } = await import('../acp/launch/acp-launch-command')
const { antigravityAgyOrcaAccount } = await import('./antigravity-agy-orca-home')
const { prepareAcpLaunch } = await import('../acp/launch/acp-structured-launch-preparation')
const { AcpListingRefused } = await import('../acp/discovery/acp-listing-account')

const folders: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  folders.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true }))
})

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), 'agy-orca-home-'))
  folders.push(path)
  return path
}

function parsed(value: unknown): AntigravityChatAuthConfig {
  return AntigravityChatAuthConfigSchema.parse(value)
}

const args = (home: AgentSessionAccountHome) =>
  acpLaunchSpecForAccount(ANTIGRAVITY_LAUNCH_SPEC, home).args({ fullAccess: false, pluginDirs: [] })

it.each([
  ['a Google account', { method: 'oauth-personal' }, 'own'],
  ['Gemini Enterprise', { method: 'oauth-business', gcpProject: 'p', gcpLocation: 'l' }, 'orca'],
  ['a Gemini API key', { method: 'gemini-api-key' }, 'orca'],
  ['gcloud', { method: 'agent-platform', gcpProject: 'p' }, 'orca']
])('runs new %s chats on agy, in the home the method alone picks', async (_case, auth, where) => {
  const homePath = folder()
  const stateDirectory = folder()
  // Nothing is installed or signed in: the answer never waits on agy.
  const home = await ANTIGRAVITY_LAUNCH_SPEC.hostBackend.select({
    command: 'agy',
    env: { PATH: '' },
    envToDelete: [],
    homePath,
    stateDirectory,
    settings: { antigravityChatAuth: parsed(auth) },
    startsProgram: true
  })
  const orcaHome = join(stateDirectory, 'antigravity-agy-chat')
  expect(home).toEqual({
    variable: 'GEMINI_HOME',
    path: where === 'own' ? join(homePath, '.gemini') : orcaHome
  })
  expect(args(home!)).toEqual(
    where === 'own'
      ? ['acp']
      : ['acp', '--gemini-dir', orcaHome, '--app-data-dir', 'antigravity-acp']
  )
})

it("resumes chats Orca's retired server started on agy, where they are", () => {
  const server = { variable: 'GEMINI_HOME', path: '/data/antigravity-chat' }
  expect(args(server)).toEqual([
    'acp',
    '--gemini-dir',
    '/data/antigravity-chat',
    '--app-data-dir',
    'antigravity-acp'
  ])
})

it("refuses a key chat with no key, and doesn't list for it", async () => {
  const home = folder()
  const env = { GEMINI_HOME: home, HOME: folder() }
  await expect(
    antigravityAgyOrcaAccount.prepare!(env, { method: 'gemini-api-key' })
  ).rejects.toMatchObject({
    reason: 'notSignedIn',
    account: 'managed',
    message: expect.stringContaining('No Gemini API key is saved')
  })
  await expect(
    antigravityAgyOrcaAccount.prepare!(env, { method: 'gemini-api-key' }, undefined, 'listing')
  ).rejects.toBeInstanceOf(AcpListingRefused)
  expect(existsSync(join(home, 'antigravity-acp', 'settings.json'))).toBe(false)
})

// Clients translate these Details by exact match, so they must reach the failure unaltered.
it.each([
  ['own', '.gemini'],
  ['orca', 'antigravity-agy-chat']
])('says why a chat in the %s home cannot sign in, word for word', async (_case, homeFolder) => {
  const { account } = acpLaunchSpecForAccount(ANTIGRAVITY_LAUNCH_SPEC, {
    variable: 'GEMINI_HOME',
    path: join('/data', homeFolder)
  })
  const startFailure = async (method: 'agent-platform' | 'gemini-api-key') =>
    providerStartupFailureFact(
      await prepareAcpLaunch(
        async () => ({
          command: '/bin/agy',
          env: { GEMINI_HOME: folder(), HOME: folder() },
          antigravityChatAuth: parsed({ method }),
          spec: { command: 'agy', account }
        }),
        () => {}
      ).catch((error: unknown) => error)
    )
  expect(await startFailure('agent-platform')).toMatchObject({
    kind: 'launchPreparationFailed',
    detail: { text: ANTIGRAVITY_CLOUD_PROJECT_MISSING }
  })
  expect(await startFailure('gemini-api-key')).toMatchObject({
    kind: 'notSignedIn',
    detail: { text: ANTIGRAVITY_API_KEY_MISSING }
  })
  hasSavedKey.mockResolvedValueOnce(true)
  expect(await startFailure('gemini-api-key')).toMatchObject({
    kind: 'notSignedIn',
    detail: { text: ANTIGRAVITY_API_KEY_UNREADABLE }
  })
})

it("gives a Google method agy's login file and every other method none", async () => {
  const home = folder()
  const user = folder()
  const login = join(user, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  mkdirSync(join(user, '.gemini', 'antigravity-cli'), { recursive: true })
  const validLogin = credential('a')
  writeFileSync(login, validLogin)
  const copy = join(home, 'antigravity-acp', 'antigravity-oauth-token')
  const env = { GEMINI_HOME: home, HOME: user, GEMINI_API_KEY: 'k' }
  const enterprise = parsed({ method: 'oauth-business', gcpProject: 'p', gcpLocation: 'l' })
  await antigravityAgyOrcaAccount.prepare!(env, enterprise)
  expect(readFileSync(copy, 'utf8')).toBe(validLogin)
  expect(readFileSync(join(home, 'antigravity-acp', 'settings.json'), 'utf8')).toBe(
    '{"auth":{"type":"oauth-business"},"gcp":{"project":"p","location":"l"}}'
  )
  await antigravityAgyOrcaAccount.prepare!(env, { method: 'gemini-api-key' })
  expect(existsSync(copy)).toBe(false)
  expect(readFileSync(login, 'utf8')).toBe(validLogin)
})

it('copies ~/.gemini rules and user skills privately into Orca home without writable symlinks', async () => {
  vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  const home = folder()
  const user = folder()
  const outside = folder()
  writeFileSync(join(outside, 'secret.md'), 'outside')
  for (const skills of [['config', 'skills'], ['skills'], ['antigravity-cli', 'skills']]) {
    const dir = join(user, '.gemini', ...skills, 'mine')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'SKILL.md'), `skill-${skills[0]}`)
  }
  writeFileSync(join(user, '.gemini', 'GEMINI.md'), 'be brief')
  if (process.platform !== 'win32') {
    symlinkSync(outside, join(user, '.gemini', 'config', 'skills', 'linked'), 'junction')
    symlinkSync(join(user, '.gemini', 'skills'), join(home, 'skills'), 'junction')
  }
  const env = { GEMINI_HOME: home, HOME: user, GEMINI_API_KEY: 'k' }
  await antigravityAgyOrcaAccount.prepare!(env, { method: 'gemini-api-key' })
  expect(readFileSync(join(home, 'GEMINI.md'), 'utf8')).toBe('be brief')
  for (const [dest, label] of [
    [['config', 'skills'], 'config'],
    [['skills'], 'skills'],
    [['antigravity-acp', 'skills'], 'antigravity-cli']
  ] as const) {
    const copiedDir = join(home, ...dest)
    expect(lstatSync(copiedDir).isSymbolicLink()).toBe(false)
    expect(lstatSync(copiedDir).isDirectory()).toBe(true)
    expect(readFileSync(join(copiedDir, 'mine', 'SKILL.md'), 'utf8')).toBe(`skill-${label}`)
  }
  expect(existsSync(join(home, 'config', 'skills', 'linked'))).toBe(false)
  // Mutating the private copy never writes back to ~/.gemini.
  writeFileSync(join(home, 'config', 'skills', 'mine', 'SKILL.md'), 'mutated')
  expect(readFileSync(join(user, '.gemini', 'config', 'skills', 'mine', 'SKILL.md'), 'utf8')).toBe(
    'skill-config'
  )
  rmSync(join(user, '.gemini', 'GEMINI.md'))
  rmSync(join(user, '.gemini', 'skills'), { recursive: true, force: true })
  await antigravityAgyOrcaAccount.prepare!(env, { method: 'gemini-api-key' })
  expect(existsSync(join(home, 'GEMINI.md'))).toBe(false)
  expect(existsSync(join(home, 'skills'))).toBe(false)
})

it.skipIf(process.platform === 'win32')(
  'replaces a destination symlink and refuses a symlinked config directory outside Orca home',
  async () => {
    vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(true)
    const home = folder()
    const user = folder()
    const outside = join(folder(), 'outside.json')
    writeFileSync(outside, '{"outside":true}')
    mkdirSync(join(user, '.gemini', 'config'), { recursive: true })
    const gateway = JSON.stringify({ gateway: { url: 'http://127.0.0.1:3425' } })
    const userConfig = join(user, '.gemini', 'config', 'config.json')
    writeFileSync(userConfig, gateway)
    mkdirSync(join(home, 'config'), { recursive: true })
    const dest = join(home, 'config', 'config.json')
    symlinkSync(outside, dest)

    await antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user },
      { method: 'oauth-personal' }
    )
    expect(lstatSync(dest).isSymbolicLink()).toBe(false)
    expect(readFileSync(dest, 'utf8')).toBe(gateway)
    expect(readFileSync(outside, 'utf8')).toBe('{"outside":true}')

    // A symlinked <orca-home>/config -> ~/.gemini/config is refused, never deleting ~/.gemini/config/config.json.
    rmSync(join(home, 'config'), { recursive: true, force: true })
    symlinkSync(join(user, '.gemini', 'config'), join(home, 'config'), 'junction')
    await expect(
      antigravityAgyOrcaAccount.prepare!(
        { GEMINI_HOME: home, HOME: user, GEMINI_API_KEY: 'k' },
        { method: 'gemini-api-key' }
      )
    ).rejects.toThrow()
    expect(lstatSync(join(home, 'config')).isSymbolicLink()).toBe(true)
    expect(readFileSync(userConfig, 'utf8')).toBe(gateway)
    rmSync(join(home, 'config'))

    // A symlinked <orca-home>/antigravity-acp/cache must not delete acp-auth-state.json outside Orca home.
    const outsideCache = folder()
    const outsideState = join(outsideCache, 'acp-auth-state.json')
    writeFileSync(outsideState, '{"methodId":"gemini-api-key"}')
    symlinkSync(outsideCache, join(home, 'antigravity-acp', 'cache'), 'junction')
    await antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user },
      { method: 'oauth-personal' }
    )
    expect(existsSync(outsideState)).toBe(true)
  }
)

it('fails closed when ~/.gemini/antigravity-cli/settings.json is malformed under oauth-personal', async () => {
  const home = folder()
  const user = folder()
  mkdirSync(join(user, '.gemini', 'antigravity-cli'), { recursive: true })
  writeFileSync(join(user, '.gemini', 'antigravity-cli', 'settings.json'), '{not-json')
  await expect(
    antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user },
      { method: 'oauth-personal' }
    )
  ).rejects.toThrow('could not be read')
  await expect(
    antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user },
      { method: 'oauth-personal' },
      undefined,
      'listing'
    )
  ).rejects.toBeInstanceOf(AcpListingRefused)
  expect(existsSync(join(home, 'antigravity-acp', 'settings.json'))).toBe(false)
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'refuses model listings with AcpListingRefused when stale gateway config cannot be cleared',
  async () => {
    const home = folder()
    const user = folder()
    const configDir = join(home, 'config')
    mkdirSync(configDir, { recursive: true })
    writeFileSync(
      join(configDir, 'config.json'),
      JSON.stringify({ gateway: { url: 'http://127.0.0.1:3425' } })
    )
    chmodSync(configDir, 0o500)
    try {
      await expect(
        antigravityAgyOrcaAccount.prepare!(
          { GEMINI_HOME: home, HOME: user, GEMINI_API_KEY: 'k' },
          { method: 'gemini-api-key' },
          undefined,
          'listing'
        )
      ).rejects.toBeInstanceOf(AcpListingRefused)
    } finally {
      chmodSync(configDir, 0o700)
    }
  }
)
