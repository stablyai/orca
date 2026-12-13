import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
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

// The test homes have no selected OS account to restore unless a test says so.
const restored = vi.hoisted((): { login: { key: string; target: string } | undefined } => ({
  login: undefined
}))
vi.mock('./native-account-launch', () => ({
  restoreSelectedAntigravityAccount: async () => restored.login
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
  restored.login = undefined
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
  writeFileSync(login, '{"refresh_token":"r"}')
  const copy = join(home, 'antigravity-acp', 'antigravity-oauth-token')
  const env = { GEMINI_HOME: home, HOME: user, GEMINI_API_KEY: 'k' }
  const enterprise = parsed({ method: 'oauth-business', gcpProject: 'p', gcpLocation: 'l' })
  await antigravityAgyOrcaAccount.prepare!(env, enterprise)
  expect(readFileSync(copy, 'utf8')).toBe('{"refresh_token":"r"}')
  expect(readFileSync(join(home, 'antigravity-acp', 'settings.json'), 'utf8')).toBe(
    '{"auth":{"type":"oauth-business"},"gcp":{"project":"p","location":"l"}}'
  )
  await antigravityAgyOrcaAccount.prepare!(env, { method: 'gemini-api-key' })
  expect(existsSync(copy)).toBe(false)
  expect(readFileSync(login, 'utf8')).toBe('{"refresh_token":"r"}')
})

it("follows the launch's saved-account restore in the chat home's unified flag", async () => {
  const flagged = async (target: string) => {
    const home = folder()
    const user = folder()
    const agyDir = join(user, '.gemini', 'antigravity-cli')
    mkdirSync(agyDir, { recursive: true })
    // Saved account B restored as the legacy token beside an `agy login` session.
    writeFileSync(join(agyDir, 'antigravity-oauth-token'), '{"refresh_token":"b"}')
    writeFileSync(join(agyDir, 'antigravity-oauth-token-unified'), 'unified')
    writeFileSync(join(agyDir, 'antigravity-oauth-token-unified-session'), '')
    restored.login = { key: target, target }
    const env = { GEMINI_HOME: home, HOME: user, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }
    await antigravityAgyOrcaAccount.prepare!(env, parsed({ method: 'oauth-personal' }))
    const copy = join(home, 'antigravity-acp')
    expect(readFileSync(join(copy, 'antigravity-oauth-token-unified'), 'utf8')).toBe('unified')
    return existsSync(join(copy, 'antigravity-oauth-token-unified-session'))
  }
  expect(await flagged('acct-b')).toBe(false)
  expect(await flagged('')).toBe(true)
})

it("brings the user's ~/.gemini rules and skills to agy's layout in the home", async () => {
  const home = folder()
  const user = folder()
  for (const skills of [['config', 'skills'], ['skills'], ['antigravity-cli', 'skills']]) {
    mkdirSync(join(user, '.gemini', ...skills, 'mine'), { recursive: true })
  }
  writeFileSync(join(user, '.gemini', 'GEMINI.md'), 'be brief')
  const env = { GEMINI_HOME: home, HOME: user, GEMINI_API_KEY: 'k' }
  await antigravityAgyOrcaAccount.prepare!(env, { method: 'gemini-api-key' })
  expect(readFileSync(join(home, 'GEMINI.md'), 'utf8')).toBe('be brief')
  expect(realpathSync(join(home, 'config', 'skills'))).toBe(
    realpathSync(join(user, '.gemini', 'config', 'skills'))
  )
  expect(realpathSync(join(home, 'skills'))).toBe(realpathSync(join(user, '.gemini', 'skills')))
  // agy's app data folder here is antigravity-acp, where ~/.gemini's is antigravity-cli.
  expect(realpathSync(join(home, 'antigravity-acp', 'skills'))).toBe(
    realpathSync(join(user, '.gemini', 'antigravity-cli', 'skills'))
  )
  rmSync(join(user, '.gemini', 'GEMINI.md'))
  await antigravityAgyOrcaAccount.prepare!(env, { method: 'gemini-api-key' })
  expect(existsSync(join(home, 'GEMINI.md'))).toBe(false)
})

it.skipIf(process.platform === 'win32')(
  'replaces a destination symlink and never traverses a symlinked config directory outside Orca home',
  async () => {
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

    // A symlinked <orca-home>/config -> ~/.gemini/config must be unlinked, never deleting ~/.gemini/config/config.json.
    rmSync(join(home, 'config'), { recursive: true, force: true })
    symlinkSync(join(user, '.gemini', 'config'), join(home, 'config'), 'junction')
    await antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user, GEMINI_API_KEY: 'k' },
      { method: 'gemini-api-key' }
    )
    expect(existsSync(join(home, 'config'))).toBe(false)
    expect(readFileSync(userConfig, 'utf8')).toBe(gateway)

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
