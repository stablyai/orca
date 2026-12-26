import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { claudeUsesOAuthTokenEnv } from './claude-non-subscription-auth'

const host = vi.hoisted(() => {
  const state: {
    managedFile: string
    shellEnv: Record<string, string>
  } = { managedFile: '', shellEnv: {} }
  return state
})
vi.mock('../../../claude-accounts/profiles/routing/claude-profile-installed-router', () => ({
  getClaudeProfileRouter: () => ({ userConfigDir: () => undefined })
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
  vi.unstubAllEnvs()
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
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
    vi.stubEnv('CLAUDE_CODE_MANAGED_SETTINGS_PATH', host.managedFile)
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
