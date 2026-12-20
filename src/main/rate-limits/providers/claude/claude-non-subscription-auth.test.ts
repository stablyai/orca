import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import {
  claudeUsesNonSubscriptionAuth,
  claudeUsesOAuthTokenEnv
} from './claude-non-subscription-auth'

const host = vi.hoisted(() => {
  const state: {
    managedFile: string
    shellEnv: Record<string, string>
    routerConfigDir: string | undefined
  } = { managedFile: '', shellEnv: {}, routerConfigDir: undefined }
  return state
})
vi.mock('../../../claude-accounts/profiles/routing/claude-profile-installed-router', () => ({
  getClaudeProfileRouter: () => ({ userConfigDir: () => host.routerConfigDir })
}))
vi.mock('../../../claude/configuration/claude-managed-settings-file', () => ({
  claudeManagedSettingsFile: (env?: NodeJS.ProcessEnv) =>
    env?.CLAUDE_CODE_MANAGED_SETTINGS_PATH ?? host.managedFile
}))
vi.mock('../../../runtime/agent-session/environment/structured-agent-shell-environment', () => ({
  hostShellEnvironment: async () => host.shellEnv
}))

const homes: string[] = []

const realPlatform = process.platform

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  host.routerConfigDir = undefined
  vi.unstubAllEnvs()
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

type Files = {
  settings?: unknown
  managed?: unknown
  globalConfig?: unknown
  /** Global config in a CLAUDE_CONFIG_DIR only the login shell sets. */
  shellConfigDirGlobalConfig?: unknown
}

async function detects(
  files: Files,
  env: {
    launch?: Record<string, string>
    shell?: Record<string, string>
    process?: Record<string, string>
  } = {}
): Promise<boolean> {
  const home = mkdtempSync(join(tmpdir(), 'orca-claude-billing-'))
  homes.push(home)
  const configDir = join(home, '.claude')
  mkdirSync(configDir)
  const write = (path: string, value: unknown): void => {
    if (value !== undefined) {
      writeFileSync(path, JSON.stringify(value))
    }
  }
  write(join(configDir, 'settings.json'), files.settings)
  write(join(home, 'managed-settings.json'), files.managed)
  write(join(home, '.claude.json'), files.globalConfig)
  if (files.shellConfigDirGlobalConfig !== undefined) {
    host.routerConfigDir = join(home, 'shell-config')
    mkdirSync(host.routerConfigDir)
    write(join(host.routerConfigDir, '.claude.json'), files.shellConfigDirGlobalConfig)
  }
  host.managedFile = join(home, 'managed-settings.json')
  host.shellEnv = env.shell ?? {}
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
  for (const name of [...CLAUDE_NON_SUBSCRIPTION_ENV, 'CLAUDE_CODE_USE_FOUNDRY']) {
    vi.stubEnv(name, env.process?.[name] ?? '')
  }
  return claudeUsesNonSubscriptionAuth(configDir, env.launch)
}

it('detects API-key or endpoint billing only from a positive setup signal', async () => {
  expect(await detects({})).toBe(false)
  // Blank, off or non-string values, a declined env key and unrelated settings are not a billing setup.
  expect(
    await detects(
      {
        settings: {
          env: {
            ANTHROPIC_BASE_URL: '',
            CLAUDE_CODE_USE_BEDROCK: 'disabled',
            CLAUDE_CODE_USE_VERTEX: '1',
            // A subscription login, not API billing.
            CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-test'
          },
          model: 'opus'
        },
        // Managed settings win, so they switch off the user's Vertex.
        managed: { env: { ANTHROPIC_BASE_URL: 1, CLAUDE_CODE_USE_VERTEX: '0' } },
        globalConfig: {
          primaryApiKey: '',
          oauthAccount: { emailAddress: 'a@example.com' },
          customApiKeyResponses: { rejected: ['declined-key-ends-0123456789'.slice(-20)] }
        }
      },
      {
        shell: { HTTPS_PROXY: 'http://proxy.example' },
        process: {
          // Claude matches a declined key by its trimmed last 20 characters.
          ANTHROPIC_API_KEY: 'sk-declined-key-ends-0123456789 ',
          CLAUDE_CODE_USE_VERTEX: 'false'
        }
      }
    )
  ).toBe(false)

  expect(await detects({ settings: { env: { ANTHROPIC_BASE_URL: 'https://gw.example' } } })).toBe(
    true
  )
  expect(await detects({ settings: { apiKeyHelper: '/bin/key-helper' } })).toBe(true)
  expect(await detects({ managed: { env: { CLAUDE_CODE_USE_BEDROCK: '1' } } })).toBe(true)
  expect(await detects({ globalConfig: { primaryApiKey: 'sk-test' } })).toBe(true)
  expect(await detects({}, { shell: { ANTHROPIC_API_KEY: 'sk-test' } })).toBe(true)
  expect(await detects({}, { process: { CLAUDE_CODE_USE_VERTEX: '1' } })).toBe(true)
  expect(await detects({ managed: { env: { CLAUDE_CODE_USE_FOUNDRY: 'true' } } })).toBe(true)
  expect(await detects({ shellConfigDirGlobalConfig: { primaryApiKey: 'sk-test' } })).toBe(true)
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  expect(await detects({}, { shell: { anthropic_api_key: 'sk-test' } })).toBe(true)
})

it('uses the system login file when the launch has no CLAUDE_CONFIG_DIR', async () => {
  expect(await detects({ globalConfig: { primaryApiKey: 'fixture' } }, { launch: {} })).toBe(true)
  expect(
    await detects(
      { globalConfig: { customApiKeyResponses: { rejected: ['fixture'] } } },
      { launch: { ANTHROPIC_API_KEY: 'fixture' } }
    )
  ).toBe(false)
})

it('reads the managed settings selected by the launch', async () => {
  const home = mkdtempSync(join(tmpdir(), 'orca-usage-policy-'))
  homes.push(home)
  const file = join(home, 'policy.json')
  writeFileSync(file, JSON.stringify({ apiKeyHelper: 'fixture' }))
  expect(await detects({}, { launch: { CLAUDE_CODE_MANAGED_SETTINGS_PATH: file } })).toBe(true)
})

it('detects CLAUDE_CODE_OAUTH_TOKEN across effective env layers and overrides', async () => {
  async function detectsOAuthEnv(
    files: { settings?: unknown; managed?: unknown },
    env: {
      launch?: Record<string, string>
      shell?: Record<string, string>
      process?: Record<string, string>
    } = {}
  ): Promise<boolean> {
    const home = mkdtempSync(join(tmpdir(), 'orca-claude-oauth-env-'))
    homes.push(home)
    const configDir = join(home, '.claude')
    mkdirSync(configDir)
    if (files.settings !== undefined) {
      writeFileSync(join(configDir, 'settings.json'), JSON.stringify(files.settings))
    }
    if (files.managed !== undefined) {
      writeFileSync(join(home, 'managed-settings.json'), JSON.stringify(files.managed))
    }
    host.managedFile = join(home, 'managed-settings.json')
    host.shellEnv = env.shell ?? {}
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('CLAUDE_CONFIG_DIR', '')
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', env.process?.CLAUDE_CODE_OAUTH_TOKEN ?? '')
    return claudeUsesOAuthTokenEnv(configDir, env.launch)
  }

  expect(await detectsOAuthEnv({})).toBe(false)
  expect(await detectsOAuthEnv({}, { process: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-oat-proc' } })).toBe(
    true
  )
  expect(await detectsOAuthEnv({}, { shell: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-oat-shell' } })).toBe(
    true
  )
  expect(
    await detectsOAuthEnv({ settings: { env: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-oat-settings' } } })
  ).toBe(true)
  expect(
    await detectsOAuthEnv({ managed: { env: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-oat-managed' } } })
  ).toBe(true)
  expect(
    await detectsOAuthEnv(
      { managed: { env: { CLAUDE_CODE_OAUTH_TOKEN: '' } } },
      { process: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-oat-proc' } }
    )
  ).toBe(false)
  const shellManagedHome = mkdtempSync(join(tmpdir(), 'orca-claude-shell-managed-'))
  homes.push(shellManagedHome)
  const shellManagedFile = join(shellManagedHome, 'shell-managed-settings.json')
  writeFileSync(shellManagedFile, JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: '' } }))
  expect(
    await detectsOAuthEnv(
      {},
      {
        process: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-oat-proc' },
        shell: { CLAUDE_CODE_MANAGED_SETTINGS_PATH: shellManagedFile }
      }
    )
  ).toBe(false)
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  expect(await detectsOAuthEnv({}, { shell: { claude_code_oauth_token: 'sk-oat-win' } })).toBe(true)
})
