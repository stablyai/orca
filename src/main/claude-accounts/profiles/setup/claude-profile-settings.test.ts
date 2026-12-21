import { createHash } from 'node:crypto'
import {
  ClaudeProfileRouter,
  type ClaudeProfileRouterSettings
} from '../routing/claude-profile-router'
import { startAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { describeClaudeProfile, claudeProfileMarkerPath } from '../claude-profile-paths'
import { provisionClaudeAccountProfile } from './claude-profile-setup'
import { ClaudeHookService } from '../../../claude/hook-service'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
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

it('keeps the profile settings while the default file is temporarily absent', async () => {
  const caseDir = mkdtempSync(join(tmpdir(), 'claude-profile-settings-absent-'))
  const source = join(caseDir, 'default-settings.json')
  const target = join(caseDir, 'account-settings.json')
  const record = join(caseDir, 'settings-sync.json')
  const write = (file: string, value: unknown): void => writeFileSync(file, JSON.stringify(value))
  try {
    write(source, { permissions: { deny: ['Read(.env)'] }, theme: 'dark' })
    expect(await syncClaudeProfileSettings(source, target, record)).toBe('synced')
    const synced = readFileSync(target, 'utf8')

    rmSync(source)

    expect(await syncClaudeProfileSettings(source, target, record)).toBe('unchanged')
    expect(readFileSync(target, 'utf8')).toBe(synced)
  } finally {
    rmSync(caseDir, { recursive: true, force: true })
  }
})

it('keeps account-local settings when the default file first appears', async () => {
  const caseDir = mkdtempSync(join(tmpdir(), 'claude-profile-settings-initial-absence-'))
  const source = join(caseDir, 'default-settings.json')
  const target = join(caseDir, 'account-settings.json')
  const record = join(caseDir, 'settings-sync.json')
  try {
    expect(await syncClaudeProfileSettings(source, target, record)).toBe('unchanged')
    expect(readFileSync(record, 'utf8')).toBe('{}\n')

    writeFileSync(target, JSON.stringify({ model: 'sonnet' }))
    writeFileSync(source, JSON.stringify({ permissions: { deny: ['Read(.env)'] }, theme: 'dark' }))

    expect(await syncClaudeProfileSettings(source, target, record)).toBe('synced')
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
      model: 'sonnet',
      permissions: { deny: ['Read(.env)'] },
      theme: 'dark'
    })
  } finally {
    rmSync(caseDir, { recursive: true, force: true })
  }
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

const command = (command: string) => ({ type: 'command', command })
const managed = command('/home/user/.orca/agent-hooks/claude-hook.sh')
const statusLine = command('/home/user/.orca/agent-hooks/claude-statusline.sh')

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

it('keeps account edits when an unchanged personal source becomes eligible', async () => {
  const { source, target, setup } = accountFixture()
  const user = command('user-stop')
  writeFileSync(
    source,
    JSON.stringify({ hooks: { Stop: [{ hooks: [managed, user] }] }, statusLine })
  )
  await setup(true)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ hooks: { Stop: [{ hooks: [user] }] } })
  const edited = {
    hooks: { Stop: [{ hooks: [user, command('account-stop')] }] },
    statusLine: command('personal')
  }
  writeFileSync(target, JSON.stringify(edited))
  await setup(false)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(edited)
})

it('copies personal shortcuts while withholding only the owned Agent View chord', async () => {
  const { home, profile, setup } = accountFixture()
  const file = join(home, 'keybindings.json')
  const target = join(profile.home, 'keybindings.json')
  const personal = { 'ctrl+k': 'chat:clear' }
  const bindings = (keys: Record<string, string>) => ({
    bindings: [{ context: 'Chat', bindings: keys }]
  })
  writeFileSync(file, JSON.stringify(bindings(personal)))
  await setup(true)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(bindings(personal))
  const user = { ...personal, 'ctrl+j': 'command:orca-agent-view' }
  writeFileSync(
    file,
    JSON.stringify(bindings({ ...user, 'ctrl+alt+g': 'command:orca-agent-view' }))
  )
  writeFileSync(
    join(home, 'orca-agent-view.json'),
    JSON.stringify({
      owner: 'stablyai/orca/claude-agent-view',
      binding: { context: 'Chat', chord: 'ctrl+alt+g' }
    })
  )
  await setup(true)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(bindings(user))
  expect(existsSync(join(profile.home, 'orca-agent-view.json'))).toBe(false)
})

it('updates mixed user hooks while deferred and retains only the existing managed commands', async () => {
  const { source, target, setup } = accountFixture()
  const mixed = (name: string) => ({ hooks: { Stop: [{ hooks: [managed, command(name)] }] } })
  writeFileSync(source, JSON.stringify(mixed('A')))
  await setup(false)
  writeFileSync(source, JSON.stringify(mixed('B')))
  await setup(true)
  const expected = { hooks: { Stop: [{ hooks: [command('B')] }, { hooks: [managed] }] } }
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(expected)
  await setup(false)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(expected)
})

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

it('inherits the deferred status line and installs hooks on enable with unchanged defaults', async () => {
  const { userHome, profile, source, target, setup } = accountFixture()
  vi.stubEnv('HOME', userHome)
  vi.stubEnv('USERPROFILE', userHome)
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(userHome, '.claude'))
  expect(homedir()).toBe(userHome)
  writeFileSync(source, JSON.stringify({ statusLine }))
  await setup(true)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({})
  await provisionClaudeAccountProfile({
    dataRoot: dir,
    profile,
    userHome,
    installHooks: (options) => new ClaudeHookService().install(options)
  })
  const settings = JSON.parse(readFileSync(target, 'utf8'))
  expect(settings.statusLine).toEqual(statusLine)
  expect(settings.hooks.Stop.length).toBeGreaterThan(0)
})

function selectedAccountFixture() {
  const { userHome, profile, source, target } = accountFixture()
  vi.stubEnv('HOME', userHome)
  vi.stubEnv('USERPROFILE', userHome)
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(userHome, '.claude'))
  expect(homedir()).toBe(userHome)
  mkdirSync(profile.home, { recursive: true })
  writeFileSync(target, JSON.stringify({ apiKeyHelper: 'account-helper' }))
  writeFileSync(
    source,
    JSON.stringify({
      apiKeyHelper: 'other-helper',
      model: 'opus',
      statusLine,
      hooks: { Stop: [{ hooks: [managed] }] }
    })
  )
  const settings: ClaudeProfileRouterSettings = {
    claudeManagedAccounts: [
      {
        id: 'account',
        email: 'account@example.invalid',
        managedAuthPath: profile.home,
        managedAuthRuntime: 'host',
        authMethod: 'subscription-oauth',
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      }
    ],
    activeClaudeManagedAccountId: 'account',
    disabledTuiAgents: [],
    agentStatusHooksEnabled: true
  }
  const installed = Promise.withResolvers<string[]>()
  const router = new ClaudeProfileRouter({
    dataRoot: dir,
    userHome,
    env: {},
    getSettings: () => settings,
    runSetup: async (job) => {
      const report = await provisionClaudeAccountProfile({
        ...job,
        installHooks: job.hooks ? (options) => new ClaudeHookService().install(options) : null
      })
      if (report.surfaces.hooks === 'merged') {
        installed.resolve(Object.keys(report.surfaces))
      }
      return report
    }
  })
  return { router, settings, installed, userHome, profile, source, target }
}

it('publishes the selected account and syncs ordinary config while hook startup is held', async () => {
  const { router, settings, profile, target } = selectedAccountFixture()
  const footprint = Promise.withResolvers<'absent'>()
  const proof = startAgentHookBirthProof(
    {
      profileBornThisLoad: true,
      updateSettingsAndFlush: async ({ agentHookAdmission }) => {
        settings.agentHookAdmission = agentHookAdmission
        settings.agentStatusHooksEnabled = false
      }
    },
    { active: true, rootTrace: 'absent', readFootprint: () => footprint.promise }
  )
  const expected = { apiKeyHelper: 'account-helper', model: 'opus' }
  try {
    router.publish()
    await router.prepareAccount('account')
    expect(readFileSync(router.pointerPath, 'utf8')).toBe(profile.home)
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(expected)
  } finally {
    footprint.resolve('absent')
    await proof
  }
  await router.prepareAccount('account')
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(expected)
  settings.agentStatusHooksEnabled = true
  settings.agentHookAdmission = { version: 3, phase: 'settled', selectedHookIds: ['codex'] }
  await router.prepareAccount('account')
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(expected)
})

it('resumes only deferred hook work for the selected account', async () => {
  const { router, settings, installed, userHome, profile, source, target } =
    selectedAccountFixture()
  settings.agentHookAdmission = { version: 3, phase: 'settled', selectedHookIds: ['codex'] }
  writeFileSync(join(userHome, '.claude', 'Sample.txt'), 'unchanged')
  await router.prepareAccount('account')
  settings.agentHookAdmission = { version: 3, phase: 'settled', selectedHookIds: ['claude'] }
  expect(readFileSync(join(profile.home, 'Sample.txt'), 'utf8')).toBe('unchanged')
  writeFileSync(source, JSON.stringify({ model: 'sonnet', statusLine }))
  router.resumeDeferredHooks()
  expect(await installed.promise).toEqual(['settings.json', 'settings.local.json', 'hooks'])
  const enabled = JSON.parse(readFileSync(target, 'utf8'))
  expect(enabled).toMatchObject({ model: 'opus', statusLine })
  expect(enabled.hooks.Stop.length).toBeGreaterThan(0)
})

it('retries a failed hook release on the next trigger', async () => {
  const { router, settings, installed, target } = selectedAccountFixture()
  settings.agentHookAdmission = { version: 3, phase: 'settled', selectedHookIds: ['codex'] }
  await router.prepareAccount('account')
  settings.agentHookAdmission = { version: 3, phase: 'settled', selectedHookIds: ['claude'] }
  const failed = Promise.withResolvers<void>()
  using _installer = vi.spyOn(ClaudeHookService.prototype, 'install').mockImplementationOnce(() => {
    setImmediate(failed.resolve)
    throw new Error('hook installation failed')
  })
  router.resumeDeferredHooks()
  await failed.promise
  expect(JSON.parse(readFileSync(target, 'utf8')).hooks).toBeUndefined()
  router.resumeDeferredHooks()
  await installed.promise
  expect(JSON.parse(readFileSync(target, 'utf8')).hooks.Stop.length).toBeGreaterThan(0)
})

it.each(['settings.json', 'settings.local.json'])(
  'retries failed %s even when hooks merged',
  async (name) => {
    const { router, settings, installed, userHome, profile } = selectedAccountFixture()
    const source = join(userHome, '.claude', name)
    const target = join(profile.home, name)
    writeFileSync(source, JSON.stringify({ statusLine }))
    settings.agentHookAdmission = { version: 3, phase: 'settled', selectedHookIds: ['codex'] }
    await router.prepareAccount('account')
    settings.agentHookAdmission = { version: 3, phase: 'settled', selectedHookIds: ['claude'] }
    writeFileSync(source, '{')
    router.resumeDeferredHooks()
    await installed.promise
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(JSON.parse(readFileSync(target, 'utf8')).statusLine).toBeUndefined()
    writeFileSync(source, JSON.stringify({ statusLine }))
    router.resumeDeferredHooks()
    await vi.waitFor(() =>
      expect(JSON.parse(readFileSync(target, 'utf8')).statusLine).toEqual(statusLine)
    )
  }
)

const latest = command('/home/other/.orca/agent-hooks/claude-statusline.sh')
const userA = command('user-a')
const userB = command('user-b')
const edit = command('account')

for (const name of ['settings.json', 'settings.local.json']) {
  it.each([
    { scenario: 'copy A then hold B', initial: statusLine, held: [latest], release: latest },
    {
      scenario: 'hold A then remove it',
      initial: statusLine,
      held: [statusLine, undefined],
      release: latest
    },
    {
      scenario: 'remove before first hold',
      initial: statusLine,
      held: [undefined, latest],
      release: latest
    },
    { scenario: 'change user command', initial: userA, held: [userB], release: userB },
    {
      scenario: 'account deletes user command',
      initial: userA,
      deleted: true,
      held: [userA],
      release: userA
    },
    {
      scenario: 'account deletes inherited managed command',
      initial: statusLine,
      deleted: true,
      held: [statusLine],
      release: statusLine
    },
    {
      scenario: 'target published before record write failed',
      initial: statusLine,
      held: [latest],
      published: true,
      release: latest
    },
    {
      scenario: 'replace pending with user command',
      initial: statusLine,
      held: [latest, userB],
      release: userB
    },
    {
      scenario: 'edit during hold',
      initial: statusLine,
      held: [latest],
      own: edit,
      release: latest
    },
    { scenario: 'empty account', initial: undefined, held: [statusLine], release: latest },
    {
      scenario: 'edit empty account',
      initial: undefined,
      held: [statusLine],
      own: edit,
      release: latest
    }
  ])(`${name} – $scenario`, async ({ initial, held, own, release, deleted, published }) => {
    const { home, profile, userHome, setup } = accountFixture()
    const source = join(home, name)
    const target = join(profile.home, name)
    const record = join(profile.home, '..', name.replace('.json', '-sync.json'))
    const read = (path: string) => JSON.parse(readFileSync(path, 'utf8')).statusLine
    if (initial) {
      writeFileSync(source, JSON.stringify({ statusLine: initial }))
      await setup(false)
      expect(read(target)).toEqual(initial)
    }
    if (deleted) {
      writeFileSync(target, '{}')
    }
    let copied = initial
    for (const personal of held) {
      writeFileSync(source, JSON.stringify({ statusLine: personal }))
      await setup(true)
      if (personal === userB) {
        copied = userB
      }
      expect(read(target)).toEqual(deleted ? undefined : copied)
      expect(read(record)).toEqual({
        copied: copied && digest(copied),
        ...((personal === statusLine || personal === latest) && { pending: true })
      })
    }
    if (own || published) {
      writeFileSync(target, JSON.stringify({ statusLine: own ?? release }))
    }
    writeFileSync(source, JSON.stringify({ statusLine: release }))
    await provisionClaudeAccountProfile({
      dataRoot: dir,
      profile,
      userHome,
      resumeHooksOnly: true,
      installHooks: null
    })
    expect(read(target)).toEqual(deleted ? undefined : (own ?? release))
    expect(read(record)).toEqual({ copied: own ? copied && digest(copied) : digest(release) })
    if (published) {
      writeFileSync(source, JSON.stringify({ statusLine }))
    }
    await setup(false)
    expect(read(target)).toEqual(deleted ? undefined : (own ?? (published ? statusLine : release)))
  })
}

it('refreshes ordinary files when setup arrives during deferred hook installation', async () => {
  const { router, settings, userHome, profile } = selectedAccountFixture()
  const source = join(userHome, '.claude', 'Current.txt')
  settings.agentHookAdmission = { version: 3, phase: 'settled', selectedHookIds: ['codex'] }
  writeFileSync(source, 'before')
  await router.prepareAccount('account')

  writeFileSync(source, 'after')
  settings.agentHookAdmission = { version: 3, phase: 'settled', selectedHookIds: ['claude'] }
  router.resumeDeferredHooks()
  await router.prepareAccount('account')
  expect(readFileSync(join(profile.home, 'Current.txt'), 'utf8')).toBe('after')
})

it('preserves an account status line through personal removal and replacement while deferred', async () => {
  const { source, target, setup } = accountFixture()
  writeFileSync(source, JSON.stringify({ statusLine }))
  await setup(false)
  writeFileSync(source, '{}')
  await setup(true)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ statusLine })
  const account = { statusLine: command('account') }
  writeFileSync(target, JSON.stringify(account))
  writeFileSync(source, JSON.stringify({ statusLine: command('personal') }))
  await setup(true)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(account)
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

it('migrates the raw MCP digest without replacing profile edits or profile-only servers', async () => {
  const source = join(dir, 'settings.json')
  const target = join(dir, 'account.json')
  const record = join(dir, 'sync.json')
  const url = 'https://tool.invalid'
  const raw = { tool: { url, headers: { Authorization: 'personal', Accept: 'text/plain' } } }
  const account = {
    mcpServers: {
      tool: { url, headers: { Authorization: 'own', Accept: 'application/json' } },
      extra: { command: 'local' }
    }
  }
  writeFileSync(source, JSON.stringify({ mcpServers: raw }))
  writeFileSync(target, JSON.stringify(account))
  writeFileSync(record, JSON.stringify({ mcpServers: digest(raw) }))
  expect(await syncClaudeProfileSettings(source, target, record)).toBe('unchanged')
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(account)
  expect(JSON.parse(readFileSync(record, 'utf8'))).toEqual({
    mcpServers: digest({ tool: { url, headers: { Accept: 'text/plain' } } })
  })
})

it('keeps a credentialed profile-only server when default servers change', async () => {
  const source = join(dir, 'settings.json')
  const target = join(dir, 'account.json')
  const record = join(dir, 'sync.json')
  const local = { url: 'https://local.invalid', headers: { Authorization: 'own' } }
  const shared = { command: 'updated' }
  writeFileSync(record, JSON.stringify({ mcpServers: digest({ old: { command: 'old' } }) }))
  writeFileSync(target, JSON.stringify({ mcpServers: { local, old: { command: 'old' } } }))
  writeFileSync(source, JSON.stringify({ mcpServers: { shared } }))

  expect(await syncClaudeProfileSettings(source, target, record)).toBe('synced')
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ mcpServers: { shared, local } })
})

it.each(['omitted', 'removed'])(
  'keeps managed credentials when mcpServers is %s',
  async (state) => {
    const source = join(dir, 'settings.json')
    const target = join(dir, 'account.json')
    const record = join(dir, 'sync.json')
    const local = { url: 'https://local.invalid', headers: { Authorization: 'own' } }
    const shared = { command: 'old' }
    if (state === 'removed') {
      writeFileSync(record, JSON.stringify({ mcpServers: digest({ shared }) }))
    }
    writeFileSync(target, JSON.stringify({ mcpServers: { local, shared } }))
    writeFileSync(source, '{}')

    expect(await syncClaudeProfileSettings(source, target, record)).toBe('synced')
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ mcpServers: { local } })
    expect(JSON.parse(readFileSync(record, 'utf8'))).toEqual({})
  }
)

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
