import fs, {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

  it('shares state from a user .claude.json that starts with a UTF-8 BOM', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-claude-provision-'))
    const userHome = join(root, 'home')
    const profileHome = join(root, 'profile', 'config')
    mkdirSync(userHome, { recursive: true })
    mkdirSync(profileHome, { recursive: true })
    writeFileSync(join(userHome, '.claude.json'), '\uFEFF{"theme":"dark","numStartups":3}')

    const report = await provisionClaudeProfile({ profileHome, userHome })

    expect(report.warnings).toEqual([])
    expect(report.surfaces['.claude.json']).toBe('synced')
    expect(JSON.parse(readFileSync(join(profileHome, '.claude.json'), 'utf8'))).toEqual({
      theme: 'dark'
    })
  })

  it('links personal skills by name into an account skills folder Claude already filled', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-claude-provision-'))
    const userHome = join(root, 'home')
    const personal = join(userHome, '.claude', 'skills')
    const profileHome = join(root, 'profile', 'config')
    const account = join(profileHome, 'skills')
    writeSkill(join(personal, 'foo'), 'personal foo')
    writeSkill(join(personal, 'clash'), 'personal clash')
    writeSkill(join(personal, 'synced', 'other-account'), 'other account')
    writeSkill(join(account, 'synced', 'this-account'), 'this account')
    writeSkill(join(account, 'clash'), 'account clash')

    const first = await provisionClaudeProfile({ profileHome, userHome })

    expect(first.surfaces.skills).toBe('linked')
    expect(realpathSync(join(account, 'foo'))).toBe(realpathSync(join(personal, 'foo')))
    expect(readFileSync(join(account, 'clash', 'SKILL.md'), 'utf8')).toBe('account clash')
    expect(readdirSync(join(account, 'synced'))).toEqual(['this-account'])
    expect(readdirSync(join(personal, 'synced'))).toEqual(['other-account'])

    const second = await provisionClaudeProfile({ profileHome, userHome })
    expect(second.surfaces.skills).toBe('unchanged')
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
  'leaves local permissions and their sync record alone for a dangling link',
  async () => {
    const fixture = profileFixture()
    const name = 'settings.local.json'
    const local = join(fixture.profileHome, name)
    const prefs = JSON.stringify({ permissions: { allow: ['Read'] }, hooks: { Stop: [] } })
    writeFileSync(local, prefs)
    symlinkSync('missing', join(fixture.defaultHome, name))
    await provisionClaudeProfile(fixture)
    expect(readFileSync(local, 'utf8')).toBe(prefs)
    expect(readdirSync(join(fixture.profileHome, '..'))).not.toContain('settings.local-sync.json')
  }
)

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

it('keeps project MCP servers added on the account and drops copies the default removed', async () => {
  const fixture = profileFixture()
  const source = join(fixture.userHome, '.claude.json')
  const target = join(fixture.profileHome, '.claude.json')
  const wrap = (mcpServers: unknown): string =>
    JSON.stringify({ projects: { repo: { mcpServers } } })
  const own = {
    added: { command: 'mine' },
    edited: { command: 'tool', args: ['mine'] },
    signedIn: { type: 'http', url: 'https://mcp.test', headers: { Authorization: 'mine' } }
  }
  const copies = {
    edited: { command: 'tool' },
    removed: { command: 'old' },
    signedIn: { type: 'http', url: 'https://mcp.test' }
  }
  writeFileSync(source, wrap(copies))
  await provisionClaudeProfile(fixture)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(JSON.parse(wrap(copies)))

  writeFileSync(target, wrap({ removed: copies.removed, ...own }))
  writeFileSync(source, wrap({}))
  for (let run = 0; run < 2; run++) {
    await provisionClaudeProfile(fixture)
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(JSON.parse(wrap(own)))
  }

  // Added again on the account, the same server is no longer a copy.
  writeFileSync(target, wrap({ removed: copies.removed }))
  await provisionClaudeProfile(fixture)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(
    JSON.parse(wrap({ removed: copies.removed }))
  )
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

it('keeps MCP servers added on the account when no record of copies exists', async () => {
  const fixture = profileFixture()
  const target = join(fixture.profileHome, '.claude.json')
  const wrap = (mcpServers: unknown): string =>
    JSON.stringify({ mcpServers, projects: { repo: { mcpServers } } })
  writeFileSync(join(fixture.userHome, '.claude.json'), wrap({ shared: { command: 'new' } }))
  writeFileSync(target, wrap({ added: { command: 'mine' }, shared: { command: 'old' } }))
  await provisionClaudeProfile(fixture)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    mcpServers: { added: { command: 'mine' }, shared: { command: 'new' } },
    projects: {
      repo: { mcpServers: { added: { command: 'mine' }, shared: { command: 'new' } } }
    }
  })
})

it.skipIf(process.platform === 'win32')(
  'syncs preferences and both settings files despite a looping backup link',
  async () => {
    const fixture = profileFixture()
    const { defaultHome, profileHome } = fixture
    symlinkSync('old.json.bak', join(defaultHome, 'old.json.bak'))
    const files = ['prefs.json', 'settings.json', 'settings.local.json']
    for (const file of files) {
      writeFileSync(join(defaultHome, file), '{"theme":"dark"}')
    }
    await provisionClaudeProfile(fixture)
    expect(readdirSync(profileHome).sort()).toEqual(files)
    for (const file of files) {
      expect(JSON.parse(readFileSync(join(profileHome, file), 'utf8'))).toEqual({ theme: 'dark' })
    }
  }
)

it.each(['Settings.JSON', 'Settings.Local.JSON'])('blocks raw hardlinks to %s', async (name) => {
  const fixture = profileFixture()
  const settings = join(fixture.defaultHome, name)
  writeFileSync(settings, '{"env":{"ANTHROPIC_API_KEY":"private"}}')
  linkSync(settings, join(fixture.defaultHome, 'alias.json'))

  await provisionClaudeProfile(fixture)
  expect(readdirSync(fixture.profileHome)).not.toContain('alias.json')
})

it('blocks a settings hardlink when the settings identity lookup fails with EIO', async () => {
  const fixture = profileFixture()
  const settings = join(fixture.defaultHome, 'settings.json')
  writeFileSync(settings, '{"env":{"ANTHROPIC_API_KEY":"private"}}')
  linkSync(settings, join(fixture.defaultHome, 'alias.json'))

  await vi.mocked(stat).withImplementation(
    (path, options) => {
      if (path === settings) {
        throw Object.assign(new Error('I/O error'), { code: 'EIO' })
      }
      return fs.promises.stat(path, options)
    },
    async () => {
      const report = await provisionClaudeProfile(fixture)
      expect(readdirSync(fixture.profileHome)).not.toContain('alias.json')
      expect(report.surfaces['alias.json']).toBe('failed')
    }
  )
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
