import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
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
  it('keeps plugin stores private when provisioning new and previously linked accounts', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-claude-plugins-'))
    const userHome = join(root, 'home')
    const plugins = join(userHome, '.claude', 'plugins')
    mkdirSync(join(plugins, 'store'), { recursive: true })
    mkdirSync(join(plugins, 'cache'))
    writeFileSync(join(plugins, 'store', 'usage.json'), 'personal')
    writeFileSync(join(plugins, 'installed_plugins.json'), 'installed')
    const work = join(root, 'work', 'home')
    const other = join(root, 'other', 'home')
    mkdirSync(work, { recursive: true })
    mkdirSync(other, { recursive: true })
    symlinkSync(plugins, join(work, 'plugins'), 'junction')

    for (const profileHome of [work, other]) {
      await provisionClaudeProfile({ profileHome, userHome })
      const local = join(profileHome, 'plugins')
      expect(readFileSync(join(local, 'installed_plugins.json'), 'utf8')).toBe('installed')
      expect(realpathSync(join(local, 'cache'))).toBe(realpathSync(join(plugins, 'cache')))
      mkdirSync(join(local, 'store'), { recursive: true })
      writeFileSync(join(local, 'store', 'usage.json'), profileHome === work ? 'work' : 'other')
    }

    await provisionClaudeProfile({ profileHome: work, userHome })
    expect(readFileSync(join(plugins, 'store', 'usage.json'), 'utf8')).toBe('personal')
    expect(readFileSync(join(work, 'plugins', 'store', 'usage.json'), 'utf8')).toBe('work')
    expect(readFileSync(join(other, 'plugins', 'store', 'usage.json'), 'utf8')).toBe('other')
  })

  it('recovers default installations without losing files created before first setup', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-claude-plugins-'))
    const userHome = join(root, 'home')
    const profileHome = join(root, 'profile')
    const shared = join(userHome, '.claude', 'plugins')
    const local = join(profileHome, 'plugins')
    const registry = 'installed_plugins.json'
    for (const dir of [shared, local]) {
      mkdirSync(join(dir, 'cache'), { recursive: true })
      mkdirSync(join(dir, 'store'))
    }
    writeFileSync(join(shared, registry), 'installed')
    writeFileSync(join(local, registry), 'early')
    writeFileSync(join(local, 'cache', 'early'), 'cached')
    writeFileSync(join(local, 'store', 'usage'), 'private')

    const report = await provisionClaudeProfile({ profileHome, userHome, firstSetup: true })

    expect.soft(readFileSync(join(local, registry), 'utf8')).toBe('installed')
    expect.soft(realpathSync(join(local, 'cache'))).toBe(realpathSync(join(shared, 'cache')))
    expect(readFileSync(join(shared, 'cache', 'early'), 'utf8')).toBe('cached')
    expect(readdirSync(join(shared, 'store'))).toEqual([])
    expect(readFileSync(join(local, 'store', 'usage'), 'utf8')).toBe('private')
    const saved = readdirSync(local).find((name) => name.endsWith('.orca-profile-merge'))
    expect(readFileSync(join(local, saved!), 'utf8')).toBe('early')
    expect(report.warnings.map((warning) => warning.code)).toEqual(['retained-conflict'])
  })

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
