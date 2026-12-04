import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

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

it('clears stale API-key ACP auth and inherited keys when switching host chats to Google', async () => {
  const home = folder()
  const stateFile = join(home, '.gemini', 'antigravity-cli', 'cache', 'acp-auth-state.json')
  mkdirSync(join(home, '.gemini', 'antigravity-cli', 'cache'), { recursive: true })
  writeFileSync(stateFile, JSON.stringify({ methodId: 'gemini-api-key' }))
  const invocation = await resolveAcpLaunchInvocation(
    ANTIGRAVITY_LAUNCH_SPEC,
    antigravityHostAccountHome(home),
    {
      resolveEnvironment: async () => ({ PATH: '/usr/bin', HOME: home, GEMINI_API_KEY: 'env-key' }),
      resolveCommandSettings: () => ({ antigravityChatAuth: { method: 'oauth-personal' } }),
      resolveCommand: () => '/opt/agy/bin/agy',
      inheritedEnv: { GEMINI_API_KEY: 'inherited-key' },
      dataDirectory: folder()
    }
  )
  expect(invocation.env).not.toHaveProperty('GEMINI_API_KEY')
  expect(invocation.envToDelete).toContain('GEMINI_API_KEY')
  expect(invocation.spec.dialect.signInAccount).toBe('system')
  expect(
    invocation.spec.authMethod?.({
      advertised: ['oauth-personal', 'gemini-api-key'],
      env: invocation.env,
      antigravityChatAuth: invocation.antigravityChatAuth
    })
  ).toBeUndefined()
  await invocation.spec.account.prepare?.(invocation.env, invocation.antigravityChatAuth)
  expect(() => readFileSync(stateFile, 'utf8')).toThrow()
  expect(invocation.spec.launchAccount?.usedBy?.(invocation)).toBe(true)
  expect(invocation.spec.launchAccount?.launchedId?.(invocation, '')).toBe('auth:oauth-personal')
  expect(invocation.spec.launchAccount?.launchedId?.(invocation, 'acct-1')).toBe('acct-1')
})

it('launches a Google chat with an unreadable ACP auth cache and leaves it alone', async () => {
  const home = folder()
  const stateFile = join(home, '.gemini', 'antigravity-cli', 'cache', 'acp-auth-state.json')
  mkdirSync(join(home, '.gemini', 'antigravity-cli', 'cache'), { recursive: true })
  writeFileSync(stateFile, '{ cut off mid-rewrite')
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
  expect(invocation.env).not.toHaveProperty('GEMINI_API_KEY')
  await expect(
    invocation.spec.account.prepare?.(invocation.env, invocation.antigravityChatAuth)
  ).resolves.toBeDefined()
  expect(readFileSync(stateFile, 'utf8')).toBe('{ cut off mid-rewrite')
})

it('keeps every credential when a launch resolved no saved account type', () => {
  const env = { PATH: '/bin', GEMINI_API_KEY: 'shell-key', GOOGLE_CLOUD_PROJECT: 'p' }
  const removed = ANTIGRAVITY_LAUNCH_SPEC.scrubEnvironment?.(env, {}, undefined) ?? []
  expect(env).toEqual({ PATH: '/bin', GEMINI_API_KEY: 'shell-key', GOOGLE_CLOUD_PROJECT: 'p' })
  expect(removed).toEqual([])
})
