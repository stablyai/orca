import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

it('excludes Orca managed Claude hooks and statusLine when excludeManagedHooks is set', () => {
  const source = join(dir, 'default-settings.json')
  const target = join(dir, 'account-settings.json')
  const record = join(dir, 'settings-sync.json')
  const write = (file: string, value: unknown): void => writeFileSync(file, JSON.stringify(value))
  const orcaStopHook = {
    hooks: [{ type: 'command', command: '/home/user/.orca/agent-hooks/claude-hook.sh' }]
  }
  const userStopHook = {
    hooks: [{ type: 'command', command: '/usr/local/bin/user-stop-hook.sh' }]
  }

  write(source, {
    model: 'opus',
    hooks: { Stop: [orcaStopHook, userStopHook] },
    statusLine: { type: 'command', command: '/home/user/.orca/agent-hooks/claude-statusline.sh' }
  })
  expect(syncClaudeProfileSettings(source, target, record, { excludeManagedHooks: true })).toBe(
    'synced'
  )
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    model: 'opus',
    hooks: { Stop: [userStopHook] }
  })

  const managedOnlyTarget = join(dir, 'managed-only-account-settings.json')
  const managedOnlyRecord = join(dir, 'managed-only-settings-sync.json')
  write(source, { model: 'opus', hooks: { Stop: [orcaStopHook] } })
  expect(
    syncClaudeProfileSettings(source, managedOnlyTarget, managedOnlyRecord, {
      excludeManagedHooks: true
    })
  ).toBe('synced')
  expect(JSON.parse(readFileSync(managedOnlyTarget, 'utf8'))).toEqual({ model: 'opus' })

  // Denial never strips managed entries already present in an existing account copy.
  write(managedOnlyTarget, { model: 'opus', hooks: { Stop: [orcaStopHook] } })
  write(source, { model: 'sonnet', hooks: { Stop: [orcaStopHook] } })
  expect(
    syncClaudeProfileSettings(source, managedOnlyTarget, managedOnlyRecord, {
      excludeManagedHooks: true
    })
  ).toBe('synced')
  expect(JSON.parse(readFileSync(managedOnlyTarget, 'utf8'))).toEqual({
    model: 'sonnet',
    hooks: { Stop: [orcaStopHook] }
  })
})

it('preserves existing destination managed entries on mode change while still syncing user hooks and statusLine', () => {
  const source = join(dir, 'default-settings.json')
  const target = join(dir, 'account-settings.json')
  const record = join(dir, 'settings-sync.json')
  const write = (file: string, value: unknown): void => writeFileSync(file, JSON.stringify(value))
  const orcaStopHook = {
    hooks: [{ type: 'command', command: '/home/user/.orca/agent-hooks/claude-hook.sh' }]
  }
  const userStopHook = {
    hooks: [{ type: 'command', command: '/usr/local/bin/user-stop-hook.sh' }]
  }
  const userPreToolHook = {
    hooks: [{ type: 'command', command: '/usr/local/bin/user-pre-tool-hook.sh' }]
  }
  const orcaStatusLine = {
    type: 'command',
    command: '/home/user/.orca/agent-hooks/claude-statusline.sh'
  }
  const userStatusLine = {
    type: 'command',
    command: '/usr/local/bin/user-statusline.sh'
  }

  // Initial sync in CLI mode copies both user and Orca entries.
  write(source, {
    model: 'opus',
    hooks: { Stop: [userStopHook, orcaStopHook] },
    statusLine: orcaStatusLine
  })
  expect(syncClaudeProfileSettings(source, target, record)).toBe('synced')

  // Switching CLI -> Chat (excludeManagedHooks: true) never scrubs existing destination managed entries,
  // while still syncing new user hooks and excluding new Orca entries from source.
  write(source, {
    model: 'opus',
    hooks: {
      Stop: [userStopHook, orcaStopHook],
      PreToolUse: [userPreToolHook],
      Notification: [orcaStopHook]
    },
    statusLine: orcaStatusLine
  })
  expect(syncClaudeProfileSettings(source, target, record, { excludeManagedHooks: true })).toBe(
    'synced'
  )
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    model: 'opus',
    hooks: {
      Stop: [userStopHook, orcaStopHook],
      PreToolUse: [userPreToolHook]
    },
    statusLine: orcaStatusLine
  })

  // A user statusLine in personal settings still syncs.
  write(source, {
    model: 'opus',
    hooks: {
      Stop: [userStopHook, orcaStopHook],
      PreToolUse: [userPreToolHook],
      Notification: [orcaStopHook]
    },
    statusLine: userStatusLine
  })
  expect(syncClaudeProfileSettings(source, target, record, { excludeManagedHooks: true })).toBe(
    'synced'
  )
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    model: 'opus',
    hooks: {
      Stop: [userStopHook, orcaStopHook],
      PreToolUse: [userPreToolHook]
    },
    statusLine: userStatusLine
  })
})
