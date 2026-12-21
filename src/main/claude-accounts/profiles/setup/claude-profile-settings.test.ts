import { describeClaudeProfile, claudeProfileMarkerPath } from '../claude-profile-paths'
import { provisionClaudeAccountProfile } from './claude-profile-setup'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as ProfilePaths from '../claude-profile-paths'

const onRead = vi.hoisted(() => ({ current: (_file: string) => {} }))
vi.mock('../claude-profile-paths', async (original) => {
  const paths = await original<typeof ProfilePaths>()
  return {
    ...paths,
    readClaudeProfileObject: (file: string) => {
      const result = paths.readClaudeProfileObject(file)
      onRead.current(file)
      return result
    }
  }
})
import { syncClaudeProfileSettings } from './claude-profile-settings'

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-profile-settings-'))
  onRead.current = () => {}
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('keeps an account edit saved between the sync’s read and its write', () => {
  const source = join(dir, 'default-settings.json')
  const target = join(dir, 'account-settings.json')
  const record = join(dir, 'settings-sync.json')
  const write = (file: string, value: unknown): void => writeFileSync(file, JSON.stringify(value))
  write(source, { model: 'opus', effort: 'low', theme: 'light' })
  expect(syncClaudeProfileSettings(source, target, record)).toBe('synced')

  write(target, { model: 'sonnet', effort: 'low', theme: 'custom:orca' })
  write(source, { model: 'opus', effort: 'high', theme: 'dark' })
  let edited = false
  onRead.current = (file) => {
    if (file === target && !edited) {
      edited = true
      write(target, { model: 'haiku', effort: 'low', theme: 'custom:orca' })
    }
  }
  expect(syncClaudeProfileSettings(source, target, record)).toBe('synced')

  // A changed default theme still replaces the account's, as on main.
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    model: 'haiku',
    effort: 'high',
    theme: 'dark'
  })
})

it('skips sign-in keys when copying defaults and keeps the account’s own sign-in values', () => {
  const source = join(dir, 'default-settings.json')
  const target = join(dir, 'account-settings.json')
  const record = join(dir, 'settings-sync.json')
  const write = (file: string, value: unknown): void => writeFileSync(file, JSON.stringify(value))

  write(source, {
    apiKeyHelper: '/bin/default-key-helper',
    awsAuthRefresh: 'aws sso login --profile default',
    awsCredentialExport: 'aws configure export-credentials --profile default',
    forceLoginMethod: 'claudeai',
    forceLoginOrgUUID: '00000000-0000-0000-0000-000000000001',
    model: 'opus',
    env: {
      ANTHROPIC_API_KEY: 'sk-ant-default-fake',
      anthropic_api_key: 'sk-ant-lower-fake',
      ANTHROPIC_AUTH_TOKEN: 'tok-default-fake',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth-default-fake',
      AWS_BEARER_TOKEN_BEDROCK: 'bedrock-default-fake',
      ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer default-fake',
      ANTHROPIC_BASE_URL: 'https://proxy.example.invalid',
      HTTP_PROXY: 'http://127.0.0.1:8080'
    }
  })
  expect(syncClaudeProfileSettings(source, target, record)).toBe('synced')

  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    model: 'opus',
    env: {
      ANTHROPIC_BASE_URL: 'https://proxy.example.invalid',
      HTTP_PROXY: 'http://127.0.0.1:8080'
    }
  })

  // Account holds its own sign-in keys (including a pre-upgrade record entry for apiKeyHelper).
  write(target, {
    apiKeyHelper: '/bin/account-key-helper',
    forceLoginOrgUUID: '00000000-0000-0000-0000-000000000002',
    model: 'opus',
    env: {
      anthropic_api_key: 'sk-ant-account-fake',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth-account-fake',
      AWS_BEARER_TOKEN_BEDROCK: 'bedrock-account-fake',
      ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer account-fake',
      ANTHROPIC_BASE_URL: 'https://proxy.example.invalid',
      HTTP_PROXY: 'http://127.0.0.1:8080'
    }
  })
  const priorRecord: unknown = JSON.parse(readFileSync(record, 'utf8'))
  write(
    record,
    Object.assign({}, priorRecord, { apiKeyHelper: 'legacy-digest-before-private-list' })
  )

  write(source, {
    apiKeyHelper: '/bin/updated-default-key-helper',
    forceLoginMethod: 'console',
    model: 'opus',
    effort: 'high',
    env: {
      ANTHROPIC_API_KEY: 'sk-ant-updated-default-fake',
      ANTHROPIC_AUTH_TOKEN: 'tok-updated-default-fake',
      ANTHROPIC_CUSTOM_HEADERS: 'X-Trace-Id: shared-trace',
      ANTHROPIC_BASE_URL: 'https://proxy-v2.example.invalid',
      HTTP_PROXY: 'http://127.0.0.1:8080'
    }
  })
  expect(syncClaudeProfileSettings(source, target, record)).toBe('synced')

  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    apiKeyHelper: '/bin/account-key-helper',
    forceLoginOrgUUID: '00000000-0000-0000-0000-000000000002',
    model: 'opus',
    effort: 'high',
    env: {
      ANTHROPIC_BASE_URL: 'https://proxy-v2.example.invalid',
      HTTP_PROXY: 'http://127.0.0.1:8080',
      anthropic_api_key: 'sk-ant-account-fake',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth-account-fake',
      AWS_BEARER_TOKEN_BEDROCK: 'bedrock-account-fake',
      ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer account-fake'
    }
  })
})

it('keeps the original source identity across denied setup, account edits and a later CLI refresh', async () => {
  const userHome = join(dir, 'personal')
  const home = join(userHome, '.claude')
  mkdirSync(home, { recursive: true })
  const profile = describeClaudeProfile(dir, 'account', {
    executionHostId: 'local',
    runtime: 'host'
  })
  const source = join(home, 'settings.json')
  const target = join(profile.home, 'settings.json')
  const record = join(profile.home, '..', 'settings-sync.json')
  const hook = (command: string) => ({ hooks: [{ type: 'command', command }] })
  const user = hook('user-stop')
  const managed = hook('/home/user/.orca/agent-hooks/claude-hook.sh')
  const statusLine = {
    type: 'command',
    command: '/home/user/.orca/agent-hooks/claude-statusline.sh'
  }
  writeFileSync(
    source,
    JSON.stringify({ hooks: { Stop: [managed, user] }, statusLine, model: 'opus' })
  )
  writeFileSync(join(home, 'keybindings.json'), '{}')
  writeFileSync(join(home, 'orca-agent-view.json'), '{}')
  let allowed = false
  const setup = () =>
    provisionClaudeAccountProfile({
      dataRoot: dir,
      profile,
      userHome,
      shouldContinue: () => allowed,
      installHooks: null
    })
  await setup()
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    hooks: { Stop: [user] },
    model: 'opus'
  })
  expect(existsSync(join(profile.home, 'keybindings.json'))).toBe(false)
  expect(existsSync(join(profile.home, 'orca-agent-view.json'))).toBe(false)
  expect(existsSync(claudeProfileMarkerPath(profile))).toBe(false)
  const initial = readFileSync(record, 'utf8')
  const edited = {
    hooks: { Stop: [user, hook('account-stop')] },
    statusLine: { type: 'command', command: 'personal' },
    model: 'opus'
  }
  writeFileSync(target, JSON.stringify(edited))
  allowed = true
  await setup()
  expect(readFileSync(record, 'utf8')).toBe(initial)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(edited)
  expect(existsSync(join(profile.home, 'keybindings.json'))).toBe(true)
  allowed = false
  writeFileSync(source, JSON.stringify({ hooks: { Stop: [hook('replacement')] }, model: 'opus' }))
  await setup()
  expect(JSON.parse(readFileSync(target, 'utf8')).hooks).toEqual({ Stop: [hook('replacement')] })
})

it('honors revocation during profile provisioning before settings publish and retries setup', async () => {
  const userHome = join(dir, 'personal')
  const home = join(userHome, '.claude')
  mkdirSync(home, { recursive: true })
  const profile = describeClaudeProfile(dir, 'account', {
    executionHostId: 'local',
    runtime: 'host'
  })
  const source = join(home, 'settings.json')
  writeFileSync(
    source,
    JSON.stringify({
      model: 'opus',
      statusLine: { type: 'command', command: '/home/user/.orca/agent-hooks/claude-statusline.sh' }
    })
  )
  let allowed = true
  onRead.current = (file) => {
    if (file === source) {
      allowed = false
    }
  }
  const setup = () =>
    provisionClaudeAccountProfile({
      dataRoot: dir,
      profile,
      userHome,
      shouldContinue: () => allowed,
      installHooks: ({ configDir }) => {
        const configPath = join(configDir, 'settings.json')
        writeFileSync(
          configPath,
          JSON.stringify({ model: 'opus', hooks: { Stop: [{ command: 'installed' }] } })
        )
        return {
          agent: 'claude',
          state: 'installed',
          configPath,
          managedHooksPresent: true,
          detail: null
        }
      }
    })
  await setup()
  const target = join(profile.home, 'settings.json')
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ model: 'opus' })
  expect(existsSync(claudeProfileMarkerPath(profile))).toBe(false)
  onRead.current = () => {}
  allowed = true
  await setup()
  expect(JSON.parse(readFileSync(target, 'utf8')).hooks).toEqual({
    Stop: [{ command: 'installed' }]
  })
  expect(existsSync(claudeProfileMarkerPath(profile))).toBe(true)
})
