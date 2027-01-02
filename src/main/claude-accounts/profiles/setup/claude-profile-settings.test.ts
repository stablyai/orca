import { createHash } from 'node:crypto'
import { describeClaudeProfile, claudeProfileMarkerPath } from '../claude-profile-paths'
import { provisionClaudeAccountProfile } from './claude-profile-setup'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as ProfilePaths from '../claude-profile-paths'

vi.mock('../../../codex-cli/command', () => ({
  resolveClaudeCommandAsync: async () => join(dir, 'no-claude')
}))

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
import { watchClaudeProfileSettings } from './claude-profile-settings-watch'

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-profile-settings-'))
  onRead.current = () => {}
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

it('keeps an account edit saved between the sync’s read and its write', async () => {
  const source = join(dir, 'default-settings.json')
  const target = join(dir, 'account-settings.json')
  const record = join(dir, 'settings-sync.json')
  const write = (file: string, value: unknown): void => writeFileSync(file, JSON.stringify(value))
  write(source, { model: 'opus', effort: 'low', theme: 'light' })
  expect(await syncClaudeProfileSettings(source, target, record)).toBe('synced')

  write(target, { model: 'sonnet', effort: 'low', theme: 'custom:orca' })
  write(source, { model: 'opus', effort: 'high', theme: 'dark' })
  let edited = false
  onRead.current = (file) => {
    if (file === target && !edited) {
      edited = true
      write(target, { model: 'haiku', effort: 'low', theme: 'custom:orca' })
    }
  }
  expect(await syncClaudeProfileSettings(source, target, record)).toBe('synced')

  // A changed default theme still replaces the account's, as on main.
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    model: 'haiku',
    effort: 'high',
    theme: 'dark'
  })
})

it('keeps a copy of an account file with a typing mistake before replacing it', async () => {
  const source = join(dir, 'default-settings.json')
  const target = join(dir, 'account-settings.json')
  const record = join(dir, 'settings-sync.json')
  const copies = () => readdirSync(dir).filter((name) => name.includes('.corrupt-'))
  const broken = '{ "permissions": { "deny": ["Bash(git push *)"], }, "model": "opus" }'
  writeFileSync(source, JSON.stringify({ permissions: { deny: ['Read(./private/**)'] } }))
  writeFileSync(target, '')
  await syncClaudeProfileSettings(source, target, record)
  expect(copies()).toEqual([])

  writeFileSync(target, broken)
  expect(await syncClaudeProfileSettings(source, target, record)).toBe('synced')
  // The default deny rules apply at once; the account's own can be copied back.
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    permissions: { deny: ['Read(./private/**)'] }
  })
  expect(copies().map((name) => readFileSync(join(dir, name), 'utf8'))).toEqual([broken])
  writeFileSync(target, broken)
  await syncClaudeProfileSettings(source, target, record)
  expect(copies()).toHaveLength(1)

  // Repaired while Orca makes its copy: the repair stays.
  writeFileSync(target, broken)
  let reads = 0
  onRead.current = (file) => {
    if (file === target && ++reads === 2) {
      writeFileSync(target, broken.replace('], }', '] }'))
    }
  }
  await syncClaudeProfileSettings(source, target, record)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toMatchObject({
    permissions: { deny: ['Bash(git push *)'] },
    model: 'opus'
  })
})

it('merges permission rules and plugins by entry when the default home changes them', async () => {
  const source = join(dir, 'default-settings.json')
  const target = join(dir, 'account-settings.json')
  const record = join(dir, 'settings-sync.json')
  const write = (file: string, value: unknown): void => writeFileSync(file, JSON.stringify(value))
  write(source, {
    permissions: { allow: ['Bash(ls *)', 'Bash(demo-old *)', 'Bash(demo-unwanted *)'] },
    enabledPlugins: { 'fmt@demo': true, 'old@demo': true }
  })
  await syncClaudeProfileSettings(source, target, record)

  write(target, {
    permissions: {
      allow: ['Bash(ls *)', 'Bash(demo-old *)', 'Bash(demo-own *)'],
      deny: ['Bash(git push *)'],
      defaultMode: 'plan'
    },
    enabledPlugins: { 'fmt@demo': true, 'old@demo': true, 'lint@demo': true },
    extraKnownMarketplaces: { demo: { source: { source: 'github', repo: 'example/demo' } } }
  })
  write(source, {
    permissions: {
      allow: ['Bash(ls *)', 'Bash(demo-unwanted *)', 'Bash(demo-new *)'],
      deny: ['Read(./private/**)']
    },
    enabledPlugins: { 'fmt@demo': false, 'docs@demo': true },
    extraKnownMarketplaces: { team: { source: { source: 'github', repo: 'example/team' } } }
  })
  expect(await syncClaudeProfileSettings(source, target, record)).toBe('synced')
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    permissions: {
      allow: ['Bash(ls *)', 'Bash(demo-own *)', 'Bash(demo-new *)'],
      deny: ['Bash(git push *)', 'Read(./private/**)'],
      defaultMode: 'plan'
    },
    enabledPlugins: { 'fmt@demo': false, 'lint@demo': true, 'docs@demo': true },
    extraKnownMarketplaces: {
      demo: { source: { source: 'github', repo: 'example/demo' } },
      team: { source: { source: 'github', repo: 'example/team' } }
    }
  })
  expect(await syncClaudeProfileSettings(source, target, record)).toBe('unchanged')
})

it('keeps account deny and ask rules when an older record has no entries', async () => {
  const source = join(dir, 'default-settings.json')
  const target = join(dir, 'account-settings.json')
  const record = join(dir, 'settings-sync.json')
  const write = (file: string, value: unknown): void => writeFileSync(file, JSON.stringify(value))
  write(record, { permissions: digest({ allow: ['Bash(demo-old *)'] }) })
  write(target, {
    permissions: {
      allow: ['Bash(demo-old *)'],
      deny: ['Bash(git push *)'],
      ask: ['Bash(demo-deploy *)']
    }
  })
  write(source, { permissions: { allow: ['Bash(ls *)'], deny: ['Read(./private/**)'] } })
  expect(await syncClaudeProfileSettings(source, target, record)).toBe('synced')
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    permissions: {
      allow: ['Bash(ls *)'],
      deny: ['Bash(git push *)', 'Read(./private/**)'],
      ask: ['Bash(demo-deploy *)']
    }
  })
})

it('skips sign-in keys when copying defaults and keeps the account’s own sign-in values', async () => {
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
  expect(await syncClaudeProfileSettings(source, target, record)).toBe('synced')

  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    model: 'opus',
    env: {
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
  expect(await syncClaudeProfileSettings(source, target, record)).toBe('synced')

  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    apiKeyHelper: '/bin/account-key-helper',
    forceLoginOrgUUID: '00000000-0000-0000-0000-000000000002',
    model: 'opus',
    effort: 'high',
    env: {
      ANTHROPIC_BASE_URL: 'https://proxy.example.invalid',
      HTTP_PROXY: 'http://127.0.0.1:8080',
      anthropic_api_key: 'sk-ant-account-fake',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth-account-fake',
      AWS_BEARER_TOKEN_BEDROCK: 'bedrock-account-fake',
      ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer account-fake'
    }
  })
})

function accountFixture() {
  const userHome = join(dir, 'personal')
  const home = join(userHome, '.claude')
  mkdirSync(home, { recursive: true })
  const profile = describeClaudeProfile(dir, 'account', {
    executionHostId: 'local',
    runtime: 'host'
  })
  const source = join(home, 'settings.json')
  const target = join(profile.home, 'settings.json')
  const setup = (skipManagedHooks: boolean) =>
    provisionClaudeAccountProfile({
      dataRoot: dir,
      profile,
      userHome,
      skipManagedHooks,
      installHooks: null
    })
  return { userHome, home, profile, source, target, setup }
}

it('finishes first setup while deferred so a later account directory stays private', async () => {
  const { home, profile, setup } = accountFixture()
  await setup(true)
  expect(existsSync(claudeProfileMarkerPath(profile))).toBe(true)
  const plugins = join(profile.home, 'plugins')
  mkdirSync(plugins)
  mkdirSync(join(home, 'plugins'))
  writeFileSync(join(plugins, 'private.json'), '{}')
  await setup(true)
  expect(lstatSync(plugins).isDirectory()).toBe(true)
  expect(existsSync(join(home, 'plugins', 'private.json'))).toBe(false)
})

it('migrates the previous filtered env digest without resetting profile edits', async () => {
  const source = join(dir, 'settings.json')
  const target = join(dir, 'account.json')
  const record = join(dir, 'sync.json')
  const previous = { ANTHROPIC_BASE_URL: 'other', COLOR: 'default' }
  const account = { env: { COLOR: 'custom', EXTRA: 'profile' } }
  writeFileSync(source, JSON.stringify({ env: { ANTHROPIC_API_KEY: 'other', ...previous } }))
  writeFileSync(target, JSON.stringify(account))
  writeFileSync(record, JSON.stringify({ env: digest(previous) }))
  expect(await syncClaudeProfileSettings(source, target, record)).toBe('unchanged')
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(account)
  expect(JSON.parse(readFileSync(record, 'utf8'))).toEqual({ env: digest({ COLOR: 'default' }) })
})

it('syncs preferences while preserving malformed profile servers', async () => {
  const source = join(dir, 'settings.json')
  const target = join(dir, 'account.json')
  const tool = { command: 'local', env: { PORT: 3000 } }
  const preferences = { theme: 'dark', model: 'opus' }
  writeFileSync(target, JSON.stringify({ theme: 'light', mcpServers: { tool, broken: null } }))
  writeFileSync(
    source,
    JSON.stringify({ ...preferences, mcpServers: { tool: { command: 'new' } } })
  )

  expect(await syncClaudeProfileSettings(source, target, join(dir, 'sync.json'))).toBe('synced')
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    ...preferences,
    mcpServers: { tool, broken: null }
  })
})

it('refreshes stale deny rules in existing host profiles only', async () => {
  const dataRoot = join(dir, 'data')
  const systemHome = join(dir, 'system')
  const hostHome = join(dataRoot, 'claude-profiles', 'host-account', 'home')
  const wslHome = join(dataRoot, 'claude-profiles', 'wsl-account', 'home')
  const orphanHome = join(dataRoot, 'claude-profiles', 'orphan-account', 'home')
  for (const home of [systemHome, hostHome, wslHome, orphanHome]) {
    mkdirSync(home, { recursive: true })
  }
  const source = join(systemHome, 'settings.json')
  const target = join(hostHome, 'settings.json')
  writeFileSync(source, JSON.stringify({ permissions: { deny: [] }, theme: 'dark' }))
  writeFileSync(target, JSON.stringify({ model: 'opus' }))
  writeFileSync(join(wslHome, 'settings.json'), JSON.stringify({ model: 'wsl-model' }))
  writeFileSync(join(orphanHome, 'settings.json'), JSON.stringify({ model: 'orphan-model' }))
  const ready = Promise.withResolvers<void>()
  const watch = watchClaudeProfileSettings({
    ready: ready.promise,
    source: () => source,
    accountHomes: () => [hostHome, wslHome, orphanHome],
    getManagedAccounts: () => [
      { id: 'host-account' },
      { id: 'wsl-account', managedAuthRuntime: 'wsl' }
    ]
  })
  try {
    await watch.refresh()
    writeFileSync(
      target,
      JSON.stringify({ model: 'sonnet', permissions: { deny: [] }, theme: 'dark' })
    )
    writeFileSync(source, JSON.stringify({ permissions: { deny: ['Read(.env)'] }, theme: 'dark' }))

    await watch.refresh()

    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
      model: 'sonnet',
      permissions: { deny: ['Read(.env)'] },
      theme: 'dark'
    })
    expect(JSON.parse(readFileSync(join(wslHome, 'settings.json'), 'utf8'))).toEqual({
      model: 'wsl-model'
    })
    expect(JSON.parse(readFileSync(join(orphanHome, 'settings.json'), 'utf8'))).toEqual({
      model: 'orphan-model'
    })
  } finally {
    watch.dispose()
    ready.resolve()
  }
})

it('clears synced keys when the default settings file is deleted', async () => {
  const dataRoot = join(dir, 'data')
  const systemHome = join(dir, 'system')
  const hostHome = join(dataRoot, 'claude-profiles', 'host-account', 'home')
  mkdirSync(systemHome, { recursive: true })
  mkdirSync(hostHome, { recursive: true })
  const source = join(systemHome, 'settings.json')
  const target = join(hostHome, 'settings.json')
  writeFileSync(source, JSON.stringify({ permissions: { deny: ['Read(.env)'] }, theme: 'dark' }))
  const ready = Promise.withResolvers<void>()
  const watch = watchClaudeProfileSettings({
    ready: ready.promise,
    source: () => source,
    accountHomes: () => [hostHome],
    getManagedAccounts: () => [{ id: 'host-account' }]
  })
  try {
    await watch.refresh()
    writeFileSync(
      target,
      JSON.stringify({ model: 'sonnet', permissions: { deny: ['Read(.env)'] }, theme: 'dark' })
    )

    rmSync(source)
    await watch.refresh()

    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ model: 'sonnet' })
  } finally {
    watch.dispose()
    ready.resolve()
  }
})
