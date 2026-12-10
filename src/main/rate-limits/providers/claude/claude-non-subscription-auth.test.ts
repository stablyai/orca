import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { claudeUsesNonSubscriptionAuth } from './claude-non-subscription-auth'

const host = vi.hoisted(() => ({ managedFile: '', shellEnv: {} as Record<string, string> }))
vi.mock('../../../claude/configuration/claude-managed-settings-file', () => ({
  claudeManagedSettingsFile: () => host.managedFile
}))
vi.mock('../../../runtime/agent-session/environment/structured-agent-shell-environment', () => ({
  hostShellEnvironment: async () => host.shellEnv
}))

const homes: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

type Files = { settings?: unknown; managed?: unknown; globalConfig?: unknown }

async function detects(
  files: Files,
  env: { shell?: Record<string, string>; process?: Record<string, string> } = {}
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
  host.managedFile = join(home, 'managed-settings.json')
  host.shellEnv = env.shell ?? {}
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
  for (const name of CLAUDE_NON_SUBSCRIPTION_ENV) {
    vi.stubEnv(name, env.process?.[name] ?? '')
  }
  return claudeUsesNonSubscriptionAuth(configDir)
}

it('detects API-key or endpoint billing only from a positive setup signal', async () => {
  expect(await detects({})).toBe(false)
  // Blank, off or non-string values, a declined env key and unrelated settings are not a billing setup.
  expect(
    await detects(
      {
        settings: {
          env: { ANTHROPIC_API_KEY: '', CLAUDE_CODE_USE_BEDROCK: 'disabled' },
          model: 'opus'
        },
        managed: { env: { ANTHROPIC_BASE_URL: 1 } },
        globalConfig: {
          primaryApiKey: '',
          oauthAccount: { emailAddress: 'a@example.com' },
          customApiKeyResponses: { rejected: ['declined-key-ends-0123456789'.slice(-20)] }
        }
      },
      {
        shell: { HTTPS_PROXY: 'http://proxy.example' },
        process: {
          ANTHROPIC_API_KEY: 'sk-declined-key-ends-0123456789',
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
})
