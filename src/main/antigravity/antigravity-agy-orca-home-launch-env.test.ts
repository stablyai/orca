import * as agyGate from '../../shared/shell/launch/agents/agy-shell-function'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { credential } from './native-account-test-fixtures'

// The one stand-in: the key Settings saved, as the store decrypts it. Everything else (the pinned
// spec, its env scrub, the chat-auth injection and prepare's check) is the real launch path.
const store = vi.hoisted((): { saved: string | null } => ({ saved: 'saved-key' }))
vi.mock('./antigravity-chat-api-key-store', () => ({
  readAntigravityChatApiKey: async () => store.saved,
  hasAntigravityChatApiKey: async () => store.saved !== null
}))

const { ANTIGRAVITY_LAUNCH_SPEC } = await import('./antigravity-acp-launch-spec')
const { antigravityAgyOrcaAccountHome } = await import('./antigravity-agy-orca-home')
const { antigravityHostAccountHome } = await import('./antigravity-host-acp')
const { resolveAcpLaunchInvocation } =
  await import('../acp/launch/acp-structured-launch-resolution')

const folders: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  folders.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true }))
  store.saved = 'saved-key'
})

function resolveKeyChat(dataDirectory: string, shell: Record<string, string>, inheritedEnv = {}) {
  return resolveAcpLaunchInvocation(
    ANTIGRAVITY_LAUNCH_SPEC,
    antigravityAgyOrcaAccountHome(dataDirectory),
    {
      resolveEnvironment: async () => shell,
      resolveCommandSettings: () => ({ antigravityChatAuth: { method: 'gemini-api-key' } }),
      resolveCommand: () => '/opt/agy/bin/agy',
      inheritedEnv,
      dataDirectory
    }
  )
}

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), 'agy-orca-env-'))
  folders.push(path)
  return path
}

it("launches a key chat on agy with the saved key and none of agy's own sign-in selectors", async () => {
  const dataDirectory = folder()
  const shell = {
    PATH: '/usr/bin',
    HOME: folder(),
    GOOGLE_API_KEY: 'google-key',
    GOOGLE_GENAI_USE_VERTEXAI: 'true',
    AGY_ADC_AUTH: '1',
    AGY_ACCOUNT: 'me@example.com',
    AGY_LLM_GATEWAY_URL: 'https://gateway.invalid'
  }
  const invocation = await resolveKeyChat(dataDirectory, shell, {
    AGY_ADC_AUTH: '1',
    AGY_LLM_GATEWAY_API_KEY: 'gateway-key'
  })
  const { env, envToDelete } = invocation
  expect(env.GEMINI_API_KEY).toBe('saved-key')
  for (const name of [
    'AGY_ADC_AUTH',
    'AGY_ACCOUNT',
    'AGY_LLM_GATEWAY_URL',
    'GOOGLE_API_KEY',
    'GOOGLE_GENAI_USE_VERTEXAI'
  ]) {
    expect(env).not.toHaveProperty(name)
  }
  // Orca's own process environment is dropped from the child too.
  expect(envToDelete).toEqual(expect.arrayContaining(['AGY_ADC_AUTH', 'AGY_LLM_GATEWAY_API_KEY']))
  expect(invocation.spec.args({ fullAccess: false, pluginDirs: [] })).toEqual(
    expect.arrayContaining(['--gemini-dir', join(dataDirectory, 'antigravity-agy-chat')])
  )
  // The final env passes the guard before agy starts; without its key it would not.
  const prepare = invocation.spec.account.prepare
  await expect(prepare?.(env, invocation.antigravityChatAuth)).resolves.toBeUndefined()
  const { GEMINI_API_KEY: _key, ...keyless } = env
  await expect(prepare?.(keyless, invocation.antigravityChatAuth)).rejects.toMatchObject({
    reason: 'notSignedIn'
  })
})

it('keeps a GEMINI_API_KEY the shell exports when no key is saved', async () => {
  store.saved = null
  const { env } = await resolveKeyChat(folder(), {
    PATH: '/usr/bin',
    HOME: folder(),
    GEMINI_API_KEY: 'shell-key',
    AGY_ADC_AUTH: '1'
  })
  expect(env.GEMINI_API_KEY).toBe('shell-key')
  expect(env).not.toHaveProperty('AGY_ADC_AUTH')
})

it('applies a saved Gemini API key to an existing host-home chat via ACP authenticate', async () => {
  const home = folder()
  const invocation = await resolveAcpLaunchInvocation(
    ANTIGRAVITY_LAUNCH_SPEC,
    antigravityHostAccountHome(home),
    {
      resolveEnvironment: async () => ({
        PATH: '/usr/bin',
        HOME: home,
        AGY_ACCOUNT: 'sub@example.com',
        AGY_ADC_AUTH: '1'
      }),
      resolveCommandSettings: () => ({ antigravityChatAuth: { method: 'gemini-api-key' } }),
      resolveCommand: () => '/opt/agy/bin/agy',
      inheritedEnv: { AGY_LLM_GATEWAY_URL: 'https://gateway.invalid' },
      dataDirectory: folder()
    }
  )
  expect(invocation.env.GEMINI_API_KEY).toBe('saved-key')
  expect(invocation.env).not.toHaveProperty('AGY_ACCOUNT')
  expect(invocation.env).not.toHaveProperty('AGY_ADC_AUTH')
  expect(invocation.envToDelete).toContain('AGY_LLM_GATEWAY_URL')
  expect(invocation.spec.dialect.signInAccount).toBe('managed')
  expect(invocation.spec.authMethodBeforeSession).toBe(true)
  expect(
    invocation.spec.authMethod?.({
      advertised: ['oauth-personal', 'gemini-api-key'],
      env: invocation.env,
      antigravityChatAuth: invocation.antigravityChatAuth
    })
  ).toBe('gemini-api-key')
  expect(invocation.spec.launchAccount?.usedBy?.(invocation)).toBe(false)
  expect(invocation.spec.launchAccount?.launchedId?.(invocation, undefined)).toBe(
    'auth:gemini-api-key'
  )
  await expect(
    invocation.spec.account.prepare?.(invocation.env, invocation.antigravityChatAuth)
  ).resolves.toBeUndefined()
  const { GEMINI_API_KEY: _key, ...keyless } = invocation.env
  await expect(
    invocation.spec.account.prepare?.(keyless, invocation.antigravityChatAuth)
  ).rejects.toMatchObject({ reason: 'notSignedIn' })
})

it('leaves an existing host-home chat on agy own Google login under oauth-personal', async () => {
  const home = folder()
  const invocation = await resolveAcpLaunchInvocation(
    ANTIGRAVITY_LAUNCH_SPEC,
    antigravityHostAccountHome(home),
    {
      resolveEnvironment: async () => ({ PATH: '/usr/bin', HOME: home, GEMINI_API_KEY: 'env-key' }),
      resolveCommandSettings: () => ({ antigravityChatAuth: { method: 'oauth-personal' } }),
      resolveCommand: () => '/opt/agy/bin/agy',
      inheritedEnv: {},
      dataDirectory: folder()
    }
  )
  expect(invocation.env.GEMINI_API_KEY).toBe('env-key')
  expect(invocation.spec.dialect.signInAccount).toBe('system')
  expect(
    invocation.spec.authMethod?.({
      advertised: ['oauth-personal', 'gemini-api-key'],
      env: invocation.env,
      antigravityChatAuth: invocation.antigravityChatAuth
    })
  ).toBeUndefined()
  expect(invocation.spec.launchAccount?.usedBy?.(invocation)).toBe(true)
  expect(invocation.spec.launchAccount?.launchedId?.(invocation, '')).toBe('auth:oauth-personal')
  expect(invocation.spec.launchAccount?.launchedId?.(invocation, 'acct-1')).toBe('acct-1')
})

it('leaves a persisted key method untouched on agy own home for listings and Google chats', async () => {
  vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  const home = folder()
  const statePath = join(home, '.gemini', 'antigravity-cli', 'cache', 'acp-auth-state.json')
  mkdirSync(dirname(statePath), { recursive: true })
  writeFileSync(statePath, '{"methodId":"gemini-api-key"}')
  const shell = { PATH: '/usr/bin', HOME: home, USERPROFILE: home, ProgramData: home }
  const invocation = await resolveAcpLaunchInvocation(
    ANTIGRAVITY_LAUNCH_SPEC,
    antigravityHostAccountHome(home),
    {
      resolveEnvironment: async () => ({ ...shell, GEMINI_API_KEY: 'env-key', AGY_ADC_AUTH: '1' }),
      resolveCommandSettings: () => ({
        antigravityChatAuth: { method: 'oauth-business', gcpProject: 'proj', gcpLocation: 'global' }
      }),
      resolveCommand: () => '/opt/agy/bin/agy',
      inheritedEnv: {},
      dataDirectory: folder()
    }
  )
  const prepare = invocation.spec.account.prepare
  const auth = invocation.antigravityChatAuth
  await expect(prepare?.(invocation.env, auth, undefined, 'listing')).resolves.toBeUndefined()
  expect(readFileSync(statePath, 'utf8')).toBe('{"methodId":"gemini-api-key"}')
  await expect(prepare?.(invocation.env, auth, undefined, 'chat')).resolves.toBeUndefined()
  expect(readFileSync(statePath, 'utf8')).toBe('{"methodId":"gemini-api-key"}')
})

it('preserves gateway env, syncs config/config.json, and clears stale override state on existing Orca-home chats under oauth-personal, while isolating non-personal methods', async () => {
  vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  const home = folder()
  const dataDirectory = folder()
  const userConfigDir = join(home, '.gemini', 'config')
  mkdirSync(userConfigDir, { recursive: true })
  const gatewayJson = JSON.stringify({ gateway: { url: 'http://127.0.0.1:3425', apiKey: 'mp-1' } })
  writeFileSync(join(userConfigDir, 'config.json'), gatewayJson)

  const orcaHome = antigravityAgyOrcaAccountHome(dataDirectory)
  const orcaPath = join(dataDirectory, 'antigravity-agy-chat')
  const staleState = join(orcaPath, 'antigravity-acp', 'cache', 'acp-auth-state.json')
  mkdirSync(dirname(staleState), { recursive: true })
  writeFileSync(staleState, '{"methodId":"gemini-api-key"}')

  const shell = {
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    PATH: '/usr/bin',
    HOME: home,
    USERPROFILE: home,
    AGY_LLM_GATEWAY_URL: 'http://127.0.0.1:3425',
    AGY_LLM_GATEWAY_API_KEY: 'mp-env'
  }
  const personal = await resolveAcpLaunchInvocation(ANTIGRAVITY_LAUNCH_SPEC, orcaHome, {
    resolveEnvironment: async () => shell,
    resolveCommandSettings: () => ({ antigravityChatAuth: { method: 'oauth-personal' } }),
    resolveCommand: () => '/opt/agy/bin/agy',
    inheritedEnv: { AGY_LLM_GATEWAY_URL: 'http://127.0.0.1:3425' },
    dataDirectory
  })
  expect(personal.env.AGY_LLM_GATEWAY_URL).toBe('http://127.0.0.1:3425')
  expect(personal.env.AGY_LLM_GATEWAY_API_KEY).toBe('mp-env')
  expect(personal.envToDelete).not.toContain('AGY_LLM_GATEWAY_URL')

  // Tokenless gateway-only personal chats succeed through both account preparation and slot setup.
  await personal.spec.account.prepare?.(personal.env, personal.antigravityChatAuth)
  expect(readFileSync(join(orcaPath, 'config', 'config.json'), 'utf8')).toBe(gatewayJson)
  expect(existsSync(staleState)).toBe(false)
  await expect(
    personal.spec.prepareSessionStore?.({
      sessionId: 'gateway-chat',
      dataDirectory,
      accountHome: orcaHome,
      env: personal.env,
      antigravityChatAuth: personal.antigravityChatAuth,
      assertCurrent: () => undefined
    })
  ).resolves.toBeDefined()

  // Switching back to Enterprise must strip gateway env, remove synced config.json, and still
  // require a real Google OAuth login (never falling back to the personal gateway).
  const enterprise = await resolveAcpLaunchInvocation(ANTIGRAVITY_LAUNCH_SPEC, orcaHome, {
    resolveEnvironment: async () => shell,
    resolveCommandSettings: () => ({
      antigravityChatAuth: { method: 'oauth-business', gcpProject: 'p', gcpLocation: 'global' }
    }),
    resolveCommand: () => '/opt/agy/bin/agy',
    inheritedEnv: { AGY_LLM_GATEWAY_URL: 'http://127.0.0.1:3425' },
    dataDirectory
  })
  expect(enterprise.env).not.toHaveProperty('AGY_LLM_GATEWAY_URL')
  expect(enterprise.envToDelete).toContain('AGY_LLM_GATEWAY_URL')
  await expect(
    enterprise.spec.account.prepare?.(enterprise.env, enterprise.antigravityChatAuth)
  ).rejects.toThrow('switching accounts')
  expect(existsSync(join(orcaPath, 'config', 'config.json'))).toBe(false)
  await expect(
    enterprise.spec.prepareSessionStore?.({
      sessionId: 'enterprise-chat-no-token',
      dataDirectory,
      accountHome: orcaHome,
      env: enterprise.env,
      antigravityChatAuth: enterprise.antigravityChatAuth,
      assertCurrent: () => undefined
    })
  ).rejects.toThrow()

  // With a Google OAuth token seeded separately, Enterprise preparation and slot setup succeed.
  mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true })
  writeFileSync(
    join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
    credential('a')
  )
  await enterprise.spec.account.prepare?.(enterprise.env, enterprise.antigravityChatAuth)
  await expect(
    enterprise.spec.prepareSessionStore?.({
      sessionId: 'enterprise-chat',
      dataDirectory,
      accountHome: orcaHome,
      env: enterprise.env,
      antigravityChatAuth: enterprise.antigravityChatAuth,
      assertCurrent: () => undefined
    })
  ).resolves.toBeDefined()
})
