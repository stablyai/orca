import type fs from 'node:fs'
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { reconcileClaudeAgentViewConfig } from '../../../claude/agent-view/agent-view-config'
import { provisionClaudeProfile } from './claude-profile-provisioning'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fs.promises>()
  return { ...actual, stat: vi.fn(actual.stat) }
})

let root: string | undefined

function writeSkill(dir: string, text: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), text)
}

afterEach(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('provisionClaudeProfile', () => {
  it('copies shared files but never saved copies or private state', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-claude-provision-'))
    const userHome = join(root, 'home')
    const defaultHome = join(userHome, '.claude')
    const profileHome = join(root, 'profile', 'config')
    mkdirSync(defaultHome, { recursive: true })
    mkdirSync(profileHome, { recursive: true })
    const shared = [
      'CLAUDE.md',
      'keybindings.json',
      'settings.local.json',
      'statusline.sh',
      'old-statusline.sh',
      'aws-credential-export.sh',
      'credential-helper.sh',
      'credential-helper',
      'credential-helper.ksh',
      'settings-helper.sh',
      'settings.json.sh',
      'credential-helper.conf.sh',
      'statusline.settings.json',
      'id_ed25519-helper.sh',
      'settings-statusline.json',
      'corp-ca.pem',
      'settings.conf',
      'DAEMON-helper.sh',
      'old-key.txt',
      'status.json.backup-helper.sh',
      'settings.work.json'
    ]
    const leaked = [
      'settings.json.bak',
      'settings.json.bak-2026-10-13',
      'settings.json.backup-before-upgrade',
      'settings.json.bak1',
      'settings.json.bak.550e8400-e29b-41d4-a716-446655440000',
      'credentials.json.bak.foo',
      'HFI-AUTH.JSON',
      'settings.json.bak.123.550e8400-e29b-41d4-a716-446655440000.tmp',
      'Settings.JSON',
      'settings copy.json',
      'keybindings.json.orig',
      'keybindings.json.old',
      'keybindings copy 2.json',
      'statusline.sh~',
      'credentials.json.backup',
      'credentials copy.json',
      'credentials copy.db',
      'credentials - Copy (2).json',
      'settings.json.tmp.15878.639ba455f44a',
      'settings.json.tmp.1a2b3c4d',
      'credentials.bak.json',
      'settings.old.json'
    ]
    for (const name of [...shared, ...leaked]) {
      writeFileSync(join(defaultHome, name), '{"env":{"ANTHROPIC_API_KEY":"sk-old"}}')
    }

    // Directories are linked whatever their name; scripts in them may be configured commands.
    mkdirSync(join(defaultHome, 'old'))
    mkdirSync(join(defaultHome, 'Local'))
    mkdirSync(join(root, 'scripts'))
    symlinkSync(join(root, 'scripts'), join(defaultHome, 'scripts.bak'), 'junction')

    await provisionClaudeProfile({ profileHome, userHome })

    const copied = readdirSync(profileHome)
    expect(copied.filter((name) => leaked.includes(name))).toEqual([])
    expect(copied).toEqual(expect.arrayContaining([...shared, 'old', 'Local', 'scripts.bak']))
  })

  it('removes only its own links to skills gone from the personal folder', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-claude-provision-'))
    const userHome = join(root, 'home')
    const personal = join(userHome, '.claude', 'skills')
    const shared = join(userHome, '.agents', 'skills')
    const profileHome = join(root, 'profile', 'config')
    const account = join(profileHome, 'skills')
    const provision = () => provisionClaudeProfile({ profileHome, userHome })
    writeSkill(join(shared, 'foo'), 'shared foo')
    writeSkill(join(personal, 'bar'), 'personal bar')
    mkdirSync(account, { recursive: true })
    symlinkSync(join(personal, '.mine'), join(account, '.mine'), 'junction')
    symlinkSync(join(personal, 'synced'), join(account, 'synced'), 'junction')
    symlinkSync(join(shared, 'foo'), join(personal, 'foo'), 'junction')
    symlinkSync(join(shared, 'foo'), join(account, 'mine'), 'junction')
    symlinkSync(join(root, 'unmounted', 'gone'), join(account, 'gone'), 'junction')
    await provision()
    expect(readdirSync(account).sort()).toEqual(['.mine', 'bar', 'foo', 'gone', 'mine', 'synced'])

    unlinkSync(join(personal, 'foo'))
    await provision()
    expect(readdirSync(account).sort()).toEqual(['.mine', 'bar', 'gone', 'mine', 'synced'])
    expect(readFileSync(join(shared, 'foo', 'SKILL.md'), 'utf8')).toBe('shared foo')

    rmSync(personal, { recursive: true })
    const report = await provision()
    expect(readdirSync(account).sort()).toEqual(['.mine', 'gone', 'mine', 'synced'])
    expect(report.warnings).toEqual([])
  })
})

it('isolates provider routing across settings, local overrides and shared state on setup and sync', async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-claude-isolation-'))
  const userHome = join(root, 'home')
  const defaultHome = join(userHome, '.claude')
  const profileHome = join(root, 'profile', 'config')
  mkdirSync(defaultHome, { recursive: true })
  mkdirSync(profileHome, { recursive: true })
  const files = ['settings.json', 'settings.local.json', '.claude.json']
  const env = {
    Anthropic_Base_Url: 'https://other.invalid',
    anthropic_custom_headers: 'X-Route: other',
    ANTHROPIC_API_KEY: 'other',
    ANTHROPIC_AUTH_TOKEN: 'other',
    Claude_Code_Use_Bedrock: '1',
    CLAUDE_CODE_USE_VERTEX: '1',
    CLAUDE_CODE_USE_FOUNDRY: '1',
    ANTHROPIC_BEDROCK_BASE_URL: 'other',
    anthropic_vertex_project_id: 'other',
    ANTHROPIC_FOUNDRY_RESOURCE: 'other',
    CLOUD_ML_REGION: 'other',
    AWS_REGION: 'other',
    Anthropic_Aws_Api_Key: 'other',
    ANTHROPIC_GOOGLE_CLOUD_BASE_URL: 'other',
    ANTHROPIC_PROFILE: 'other',
    ANTHROPIC_FEDERATION_RULE_ID: 'other',
    ANTHROPIC_WORKSPACE_ID: 'other',
    CLAUDE_CODE_USE_ANTHROPIC_AWS: '1',
    CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD: '1',
    CLAUDE_CODE_USE_MANTLE: '1',
    ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION: 'other',
    AWS_CONTAINER_AUTHORIZATION_TOKEN: 'other',
    Aws_Security_Token: 'other',
    AZURE_CLIENT_CERTIFICATE_PASSWORD: 'other',
    GOOGLE_APPLICATION_CREDENTIALS: 'other',
    CLAUDE_CODE_CUSTOM_OAUTH_URL: 'other'
  }
  const prefs = { model: 'opus', permissions: { allow: ['Read'] }, hooks: { Stop: [] } }
  const server = { command: 'tool', env: { MODE: 'safe' } }
  for (const theme of ['dark', 'light']) {
    const source = JSON.stringify({
      ...prefs,
      theme,
      apiKeyHelper: 'other',
      awsAuthRefresh: 'other',
      awsCredentialExport: 'other',
      otelHeadersHelper: 'other',
      env: { ...env, COLOR: theme },
      mcpServers: { tool: { ...server, env: { ...server.env, ...env } } }
    })
    for (const file of files) {
      writeFileSync(join(file === '.claude.json' ? userHome : defaultHome, file), source)
    }
    const report = await provisionClaudeProfile({ userHome, profileHome })
    expect(report.warnings).toEqual([])
    for (const file of files) {
      expect(
        readFileSync(join(file === '.claude.json' ? userHome : defaultHome, file), 'utf8')
      ).toBe(source)
      const target = join(profileHome, file)
      const expected = {
        ...(file === '.claude.json' ? {} : prefs),
        theme,
        env: { COLOR: theme, ...(theme === 'light' ? { ANTHROPIC_API_KEY: 'own' } : {}) },
        mcpServers: { tool: server }
      }
      expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(expected)
      writeFileSync(
        target,
        JSON.stringify({ ...expected, env: { COLOR: theme, ANTHROPIC_API_KEY: 'own' } })
      )
    }
  }
})

it('skips unreadable or ambiguous configuration without falling back to a raw copy', async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-claude-invalid-'))
  const userHome = join(root, 'home')
  const defaultHome = join(userHome, '.claude')
  const profileHome = join(root, 'profile', 'config')
  mkdirSync(defaultHome, { recursive: true })
  mkdirSync(profileHome, { recursive: true })
  const files = ['settings.json', 'settings.local.json', '.claude.json']
  for (const source of [
    '{"env":',
    '[]',
    '{"env":["ANTHROPIC_API_KEY=other"]}',
    '{"env":{"X":{}}}',
    '{"mcpServers":[{"env":{"ANTHROPIC_API_KEY":"private"}}]}',
    '{"mcpServers":{"tool":[{"env":{"ANTHROPIC_API_KEY":"private"}}]}}'
  ]) {
    for (const file of files) {
      writeFileSync(join(file === '.claude.json' ? userHome : defaultHome, file), source)
    }
    const report = await provisionClaudeProfile({ userHome, profileHome })
    for (const file of files) {
      expect(report.surfaces[file]).toBe('failed')
      expect(
        readFileSync(join(file === '.claude.json' ? userHome : defaultHome, file), 'utf8')
      ).toBe(source)
    }
    expect(readdirSync(profileHome)).toEqual([])
  }
})

function profileFixture() {
  root = mkdtempSync(join(tmpdir(), 'orca-claude-copy-'))
  const userHome = join(root, 'home')
  const defaultHome = join(userHome, '.claude')
  const profileHome = join(root, 'profile', 'config')
  mkdirSync(defaultHome, { recursive: true })
  mkdirSync(profileHome, { recursive: true })
  return { userHome, defaultHome, profileHome }
}

it.skipIf(process.platform === 'win32')(
  'rejects private aliases while sharing linked preferences and respecting destination links',
  async () => {
    const fixture = profileFixture()
    const { defaultHome, profileHome, userHome } = fixture
    writeFileSync(
      join(defaultHome, '.credentials.json'),
      '{"claudeAiOauth":{"accessToken":"private"}}'
    )
    symlinkSync('.credentials.json', join(defaultHome, 'settings.local.json'))
    symlinkSync('settings.local.json', join(defaultHome, 'prefs.json'))
    writeFileSync(join(userHome, 'prefs'), '{"model":"opus","env":{"ANTHROPIC_API_KEY":"other"}}')
    symlinkSync(join(userHome, 'prefs'), join(defaultHome, 'settings.json'))
    linkSync(join(userHome, 'prefs'), join(defaultHome, 'alias.json'))
    writeFileSync(join(userHome, 'safe'), 'shared')
    symlinkSync(join(userHome, 'safe'), join(defaultHome, 'script'))
    symlinkSync('script', join(defaultHome, 'custom'))
    writeFileSync(join(userHome, 'own'), 'own')
    symlinkSync(join(userHome, 'own'), join(profileHome, 'custom'))
    await provisionClaudeProfile(fixture)
    expect(readdirSync(profileHome).sort()).toEqual(['custom', 'script', 'settings.json'])
    expect(JSON.parse(readFileSync(join(profileHome, 'settings.json'), 'utf8'))).toEqual({
      model: 'opus'
    })
    expect(readFileSync(join(profileHome, 'script'), 'utf8')).toBe('shared')
    expect(readFileSync(join(profileHome, 'custom'), 'utf8')).toBe('own')
  }
)

it('keeps credentialed MCP definitions intact across settings and global and project state', async () => {
  const fixture = profileFixture()
  const { defaultHome, profileHome, userHome } = fixture
  const url = 'https://tool.invalid'
  const own = {
    env: { ANTHROPIC_API_KEY: 'own' },
    headers: { Authorization: 'own', 'Ocp-Apim-Subscription-Key': 'own', 'X-Auth': 'own' }
  }
  const old = { type: 'http', url, ...own }
  const current = {
    stable: old,
    public: { command: 'old' },
    path: { command: 'tool', env: { ...own.env, PATH: '/trusted' } },
    endpoint: { command: 'tool', env: { ...own.env, SERVICE_URL: url } },
    cwd: { command: 'tool', cwd: '/trusted', ...own },
    moved: old,
    transport: old,
    command: { command: 'old', ...own },
    args: { command: 'tool', args: ['old'], ...own }
  }
  const clean = {
    type: 'http',
    url,
    env: { ANTHROPIC_MODEL: 'opus' },
    headers: { Accept: 'text/plain' }
  }
  const incoming = {
    public: { command: 'new' },
    path: { command: 'tool', env: { PATH: '/other' } },
    endpoint: { command: 'tool', env: { SERVICE_URL: `${url}/new` } },
    cwd: { command: 'tool', cwd: '/other' },
    moved: { ...clean, url: `${url}/new` },
    transport: { ...clean, type: 'sse' },
    command: { command: 'new' },
    args: { command: 'tool', args: ['new'] }
  }
  const wrap = (mcpServers: unknown, state: boolean) =>
    JSON.stringify({ mcpServers, ...(state ? { projects: { repo: { mcpServers } } } : {}) })
  for (const file of ['settings.json', 'settings.local.json', '.claude.json']) {
    const state = file === '.claude.json'
    const source = join(state ? userHome : defaultHome, file)
    const target = join(profileHome, file)
    writeFileSync(source, wrap(current, state))
    await provisionClaudeProfile(fixture)
    expect(JSON.parse(readFileSync(target, 'utf8')).mcpServers.stable).toEqual({
      type: 'http',
      url
    })
    writeFileSync(target, wrap(current, state))
    writeFileSync(
      source,
      wrap(
        {
          ...incoming,
          stable: {
            ...clean,
            env: { ...clean.env, ANTHROPIC_PROFILE: 'other' },
            headers: {
              ...clean.headers,
              authorization: 'other',
              'X-Api-Key': 'other',
              'Ocp-Apim-Subscription-Key': 'other',
              'X-Auth': 'other',
              Cookie: 'other'
            }
          }
        },
        state
      )
    )
    await provisionClaudeProfile(fixture)
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(
      JSON.parse(wrap({ ...current, public: incoming.public }, state))
    )
  }
})

it('keeps files edited in the account folder and updates only untouched copies', async () => {
  const fixture = profileFixture()
  const personal = (name: string) => join(fixture.defaultHome, name)
  const account = (name: string) => join(fixture.profileHome, name)
  const read = (names: string[]) => names.map((name) => readFileSync(account(name), 'utf8'))
  const names = ['CLAUDE.md', 'keybindings.json', 'mine.sh', 'shared.sh']
  const keys = (chord: string) => `{"bindings":[{"context":"Chat","bindings":{"${chord}":"a"}}]}`
  const memory = '@~/.claude/CLAUDE.md\n- Never push to main\n'
  for (const name of names) {
    writeFileSync(personal(name), 'v1')
  }
  writeFileSync(personal('keybindings.json'), keys('ctrl+a'))
  // An account from before copies were recorded.
  writeFileSync(account('CLAUDE.md'), memory)
  await provisionClaudeProfile(fixture)
  expect(read(names)).toEqual([memory, keys('ctrl+a'), 'v1', 'v1'])

  // The shortcut Orca adds to the account's keybindings.json is no edit.
  await reconcileClaudeAgentViewConfig(account('settings.json'), true)
  writeFileSync(personal('keybindings.json'), keys('ctrl+b'))
  writeFileSync(account('mine.sh'), 'edited')
  writeFileSync(personal('mine.sh'), 'v2')
  writeFileSync(personal('shared.sh'), 'v2')
  await provisionClaudeProfile(fixture)
  expect(read(names)).toEqual([memory, keys('ctrl+b'), 'edited', 'v2'])

  writeFileSync(account('keybindings.json'), keys('ctrl+e'))
  for (const version of ['v3', 'v4']) {
    writeFileSync(personal('keybindings.json'), keys(version))
    writeFileSync(personal('mine.sh'), version)
    writeFileSync(personal('shared.sh'), version)
    await provisionClaudeProfile(fixture)
    expect(read(names)).toEqual([memory, keys('ctrl+e'), 'edited', version])
  }
})

it('syncs personal keys without importing or losing the account’s Agent View shortcut', async () => {
  const fixture = profileFixture()
  const personal = join(fixture.defaultHome, 'keybindings.json')
  const account = join(fixture.profileHome, 'keybindings.json')
  const sync = () => provisionClaudeProfile({ ...fixture, skipManagedHooks: true })
  const keys = () => JSON.parse(readFileSync(account, 'utf8')).bindings
  writeFileSync(personal, '{"bindings":[{"context":"Chat","bindings":{"ctrl+alt+g":"mine"}}]}')
  await reconcileClaudeAgentViewConfig(join(fixture.defaultHome, 'settings.json'), true)
  await sync()
  expect(keys()).toEqual([{ context: 'Chat', bindings: { 'ctrl+alt+g': 'mine' } }])

  await reconcileClaudeAgentViewConfig(join(fixture.profileHome, 'settings.json'), true)
  await sync()
  writeFileSync(personal, readFileSync(personal, 'utf8').replace('ctrl+alt+g', 'ctrl+a'))
  await sync()
  expect(keys()).toEqual([
    { context: 'Chat', bindings: { 'ctrl+a': 'mine' } },
    { context: 'Chat', bindings: { 'ctrl+alt+h': 'command:orca-agent-view' } }
  ])

  writeFileSync(account, '{"bindings":[{"context":"Chat","bindings":{"ctrl+a":"mine"}}]}')
  await sync()
  expect(keys()).toEqual([{ context: 'Chat', bindings: { 'ctrl+a': 'mine' } }])
})

it('preserves a personal shortcut deletion across account sync and the first launch in a new account', async () => {
  const fixture = profileFixture()
  const personal = join(fixture.defaultHome, 'keybindings.json')
  const account = join(fixture.profileHome, 'keybindings.json')
  const sync = () => provisionClaudeProfile({ ...fixture, skipManagedHooks: true })
  await reconcileClaudeAgentViewConfig(join(fixture.defaultHome, 'settings.json'), true)
  await sync()
  await reconcileClaudeAgentViewConfig(join(fixture.profileHome, 'settings.json'), true)
  expect(readFileSync(account, 'utf8')).toContain('command:orca-agent-view')

  const own = '{"bindings":[{"context":"Chat","bindings":{"ctrl+x":"mine"}}]}'
  writeFileSync(personal, own)
  await sync()
  expect(readFileSync(account, 'utf8')).toBe(own)

  const next = join(fixture.userHome, 'another-account')
  const reassigned = '{"bindings":[{"context":"Chat","bindings":{"ctrl+alt+g":"mine"}}]}'
  writeFileSync(personal, reassigned)
  mkdirSync(next)
  await provisionClaudeProfile({ ...fixture, profileHome: next, skipManagedHooks: true })
  await reconcileClaudeAgentViewConfig(join(next, 'settings.json'), true, fixture.defaultHome)
  expect(readFileSync(join(next, 'keybindings.json'), 'utf8')).toBe(reassigned)
})

it('drops copied project MCP servers when default omits mcpServers or removes project', async () => {
  const fixture = profileFixture()
  const source = join(fixture.userHome, '.claude.json')
  const target = join(fixture.profileHome, '.claude.json')
  const copied = { command: 'old' }
  const added = { command: 'mine' }

  // Removing the mcpServers key from a project entry drops unedited copies and clears the digest.
  writeFileSync(
    source,
    JSON.stringify({
      projects: {
        repo: { hasTrustDialogAccepted: true, mcpServers: { removed: copied } }
      }
    })
  )
  await provisionClaudeProfile(fixture)
  writeFileSync(
    target,
    JSON.stringify({
      projects: {
        repo: { hasTrustDialogAccepted: true, mcpServers: { removed: copied, added } }
      }
    })
  )
  writeFileSync(source, JSON.stringify({ projects: { repo: { hasTrustDialogAccepted: true } } }))
  await provisionClaudeProfile(fixture)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    projects: { repo: { hasTrustDialogAccepted: true, mcpServers: { added } } }
  })

  // Re-adding the same server on the account later is kept because its copy digest was cleared.
  writeFileSync(
    target,
    JSON.stringify({
      projects: {
        repo: { hasTrustDialogAccepted: true, mcpServers: { removed: copied, added } }
      }
    })
  )
  await provisionClaudeProfile(fixture)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    projects: {
      repo: { hasTrustDialogAccepted: true, mcpServers: { removed: copied, added } }
    }
  })

  // Removing the project entry altogether from the default config drops unedited copies too.
  writeFileSync(
    source,
    JSON.stringify({
      projects: {
        solo: { mcpServers: { removed: copied } },
        mixed: { mcpServers: { removed: copied } }
      }
    })
  )
  await provisionClaudeProfile(fixture)
  writeFileSync(
    target,
    JSON.stringify({
      projects: {
        solo: { mcpServers: { removed: copied } },
        mixed: { mcpServers: { removed: copied, added } }
      }
    })
  )
  writeFileSync(source, JSON.stringify({}))
  await provisionClaudeProfile(fixture)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    projects: { mixed: { mcpServers: { added } } }
  })
})

it('keeps copied project MCP servers while the default projects are malformed', async () => {
  const fixture = profileFixture()
  const source = join(fixture.userHome, '.claude.json')
  const target = join(fixture.profileHome, '.claude.json')
  const record = join(fixture.profileHome, '..', 'claude-state-sync.json')
  const servers = { copy: { command: 'old' } }
  writeFileSync(source, JSON.stringify({ projects: { repo: { mcpServers: servers } } }))
  await provisionClaudeProfile(fixture)
  const saved = [readFileSync(target, 'utf8'), readFileSync(record, 'utf8')]

  for (const malformed of [
    '{"projects":{"repo":',
    '{"projects":[]}',
    '{"projects":{"repo":null}}'
  ]) {
    writeFileSync(source, malformed)
    await provisionClaudeProfile(fixture)
    expect([readFileSync(target, 'utf8'), readFileSync(record, 'utf8')]).toEqual(saved)
  }

  writeFileSync(source, '{"projects":{}}')
  await provisionClaudeProfile(fixture)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ projects: {} })
})

it.skipIf(process.platform === 'win32')(
  'keeps legacy account state out of linked settings',
  async () => {
    const fixture = profileFixture()
    const legacy = join(fixture.defaultHome, '.config.json')
    writeFileSync(legacy, '{"primaryApiKey":"private"}')
    symlinkSync('.config.json', join(fixture.defaultHome, 'settings.json'))
    linkSync(legacy, join(fixture.defaultHome, 'settings.local.json'))

    const report = await provisionClaudeProfile(fixture)
    expect(report.surfaces['settings.json']).toBe('absent')
    expect(report.surfaces['settings.local.json']).toBe('absent')
    expect(readdirSync(fixture.profileHome)).toEqual(['.claude.json'])
    expect(readFileSync(join(fixture.profileHome, '.claude.json'), 'utf8')).not.toContain('private')
  }
)
