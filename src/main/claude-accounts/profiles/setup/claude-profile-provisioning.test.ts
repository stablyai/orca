import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { provisionClaudeProfile } from './claude-profile-provisioning'

let root: string | undefined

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
    '{"env":{"X":{}}}'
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
