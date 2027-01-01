import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  grantClaudeFolderTrust,
  isClaudeWorkspaceTrusted,
  resolveClaudeGlobalConfigFile,
  shouldPreferLegacyClaudeConfig
} from './claude-folder-trust-file'
import {
  resolveClaudeGlobalConfigFileAsync,
  resolveLocalClaudeTrustConfigAsync
} from './claude-folder-trust-file-async'
import { createClaudeGlobalConfig } from './claude-global-config-creation'

let root: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-claude-trust-')))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function writeConfig(file: string, value: unknown, mode = 0o600): void {
  writeFileSync(file, JSON.stringify(value), { mode })
  chmodSync(file, mode)
}

function readConfig(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(file, 'utf-8'))
}

describe('grantClaudeFolderTrust', () => {
  it('merges the key and keeps every other field', async () => {
    const file = join(root, '.claude.json')
    writeConfig(file, {
      oauthAccount: { emailAddress: 'x' },
      mcpServers: { a: {} },
      projects: { '/elsewhere': { hasTrustDialogAccepted: true, allowedTools: [] } }
    })
    await expect(grantClaudeFolderTrust({ configFile: file, folderKeys: ['/wt'] })).resolves.toBe(
      'granted'
    )
    expect(readConfig(file)).toEqual({
      oauthAccount: { emailAddress: 'x' },
      mcpServers: { a: {} },
      projects: {
        '/elsewhere': { hasTrustDialogAccepted: true, allowedTools: [] },
        '/wt': { hasTrustDialogAccepted: true }
      }
    })
  })

  // Windows reports every writable file as 0666 and has no owner-only mode to preserve.
  it.skipIf(process.platform === 'win32')(
    'keeps an owner-only mode through the rewrite',
    async () => {
      const file = join(root, '.claude.json')
      writeConfig(file, {}, 0o600)
      await grantClaudeFolderTrust({ configFile: file, folderKeys: ['/wt'] })
      expect(statSync(file).mode & 0o777).toBe(0o600)
    }
  )

  it('creates a missing config holding only the trust, unless its folder or a backup says not to', async () => {
    const file = join(root, '.claude.json')
    await expect(grantClaudeFolderTrust({ configFile: file, folderKeys: ['/wt'] })).resolves.toBe(
      'granted'
    )
    expect(readConfig(file)).toEqual({ projects: { '/wt': { hasTrustDialogAccepted: true } } })
    expect(readdirSync(root)).toEqual(['.claude.json'])
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600)
    }
    // A config Claude wrote after Orca's probe is never replaced.
    await expect(createClaudeGlobalConfig(file, {})).resolves.toBe('exists')
    expect(readConfig(file)).toEqual({ projects: { '/wt': { hasTrustDialogAccepted: true } } })
    expect(readdirSync(root)).toEqual(['.claude.json'])

    const inMissingFolder = join(root, 'absent', '.claude.json')
    await expect(
      grantClaudeFolderTrust({ configFile: inMissingFolder, folderKeys: ['/wt'] })
    ).resolves.toBe('missing-config')
    expect(existsSync(join(root, 'absent'))).toBe(false)

    // Claude tells the user how to restore a lost config only while the file is missing.
    const lost = join(root, 'lost', '.claude.json')
    mkdirSync(join(root, 'lost', 'backups'), { recursive: true })
    writeConfig(join(root, 'lost', 'backups', '.claude.json.backup.1796000000000'), {})
    await expect(grantClaudeFolderTrust({ configFile: lost, folderKeys: ['/wt'] })).resolves.toBe(
      'missing-config'
    )
    expect(existsSync(lost)).toBe(false)
  })

  it('leaves a corrupt file byte-for-byte untouched', async () => {
    const file = join(root, '.claude.json')
    writeFileSync(file, '{"oauthAccount": ', { mode: 0o600 })
    await expect(grantClaudeFolderTrust({ configFile: file, folderKeys: ['/wt'] })).resolves.toBe(
      'unreadable'
    )
    expect(readFileSync(file, 'utf-8')).toBe('{"oauthAccount": ')
  })

  // A file link needs the symlink privilege on Windows (Developer Mode).
  it.skipIf(process.platform === 'win32')(
    'updates a symlinked config through its target and keeps the link',
    async () => {
      const target = join(root, 'dotfiles-claude.json')
      const link = join(root, '.claude.json')
      writeConfig(target, { theme: 'dark' })
      symlinkSync(target, link)
      await grantClaudeFolderTrust({ configFile: link, folderKeys: ['/wt'] })
      expect(lstatSync(link).isSymbolicLink()).toBe(true)
      expect(readConfig(target)).toEqual({
        theme: 'dark',
        projects: { '/wt': { hasTrustDialogAccepted: true } }
      })
    }
  )

  it.skipIf(process.platform === 'win32')(
    'creates a missing config where a dangling link in a symlinked folder points',
    async () => {
      mkdirSync(join(root, 'home'))
      mkdirSync(join(root, 'dot', 'claude'), { recursive: true })
      symlinkSync(join(root, 'dot', 'claude'), join(root, 'home', '.claude'))
      const link = join(root, 'home', '.claude', '.claude.json')
      symlinkSync('../c.json', link)
      await expect(grantClaudeFolderTrust({ configFile: link, folderKeys: ['/wt'] })).resolves.toBe(
        'granted'
      )
      expect(lstatSync(link).isSymbolicLink()).toBe(true)
      expect(readConfig(join(root, 'dot', 'c.json'))).toEqual({
        projects: { '/wt': { hasTrustDialogAccepted: true } }
      })
      expect(readdirSync(join(root, 'home'))).toEqual(['.claude'])
      expect(readdirSync(join(root, 'dot')).sort()).toEqual(['c.json', 'claude'])
    }
  )
})

describe('isClaudeWorkspaceTrusted', () => {
  const keyStyle = process.platform === 'win32' ? ('win32' as const) : ('posix' as const)
  const key = (folder: string): string => folder.replaceAll('\\', '/')

  it('takes trust from the folder, its checkout or a plain parent, never past a checkout root', async () => {
    const configFile = join(root, '.claude.json')
    const repo = join(root, 'dev', 'repo')
    const plain = join(root, 'dev', 'plain')
    const main = join(root, 'main')
    mkdirSync(join(repo, '.git'), { recursive: true })
    mkdirSync(join(repo, 'src'))
    mkdirSync(plain)
    const trusted = (trustedFolder: string, folder: string, extraPaths?: string[]) => {
      writeConfig(configFile, {
        projects: { [key(trustedFolder)]: { hasTrustDialogAccepted: true } }
      })
      return isClaudeWorkspaceTrusted({ configFile, keyStyle }, folder, extraPaths)
    }

    await expect(trusted(repo, repo)).resolves.toBe(true)
    await expect(trusted(repo, join(repo, 'src'))).resolves.toBe(true)
    await expect(trusted(join(root, 'dev'), plain)).resolves.toBe(true)
    // Claude 2.1.358 asks in a repository cloned under a trusted folder.
    await expect(trusted(join(root, 'dev'), repo)).resolves.toBe(false)
    await expect(trusted(join(root, 'other'), repo)).resolves.toBe(false)
    // A linked worktree is trusted through its main checkout alone, not a folder above that.
    await expect(trusted(main, repo, [main])).resolves.toBe(true)
    await expect(trusted(root, repo, [main])).resolves.toBe(false)

    writeConfig(configFile, { projects: { [key(repo)]: { hasTrustDialogAccepted: false } } })
    await expect(isClaudeWorkspaceTrusted({ configFile, keyStyle }, repo)).resolves.toBe(false)
  })

  it('reads the config of a custom CLAUDE_CONFIG_DIR, and trusts nothing when it is broken', async () => {
    const repo = join(root, 'repo')
    const configDir = join(root, 'account')
    mkdirSync(repo)
    mkdirSync(configDir)
    writeConfig(join(root, '.claude.json'), {
      projects: { [key(repo)]: { hasTrustDialogAccepted: true } }
    })
    const trusted = async (): Promise<boolean> => {
      const target = await resolveLocalClaudeTrustConfigAsync({
        workspacePath: repo,
        env: { HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: configDir },
        claudeAuth: null,
        wslDistro: null
      })
      return isClaudeWorkspaceTrusted(target!, repo)
    }
    await expect(trusted()).resolves.toBe(false)
    const file = join(configDir, '.claude.json')
    writeConfig(file, { projects: { [key(repo)]: { hasTrustDialogAccepted: true } } })
    await expect(trusted()).resolves.toBe(true)
    writeFileSync(file, '{"projects": ')
    await expect(trusted()).resolves.toBe(false)
  })
})

describe('resolveClaudeGlobalConfigFile', () => {
  const probe = mkdtempSync(join(tmpdir(), 'claude-trust-case-'))
  writeFileSync(join(probe, 'a'), '')
  rmSync(probe, { recursive: true, force: true })
  const style = process.platform === 'win32' ? 'win32' : 'posix'
  const resolveSync = (env: Record<string, string | undefined>) =>
    resolveClaudeGlobalConfigFile({
      env,
      homeDir: root,
      style,
      stat: (filePath) => statSync(filePath, { throwIfNoEntry: false }) ?? null
    })
  const resolveAsync = (env: Record<string, string | undefined>) =>
    resolveClaudeGlobalConfigFileAsync({ env, homeDir: root, style })

  it('matches Claude Code for 0-byte, read-only, non-empty, case-mismatched .config.json and empty CLAUDE_CONFIG_DIR', async () => {
    const profile = join(root, 'profile')
    mkdirSync(profile)
    const primary = join(profile, '.claude.json')
    const legacy = join(profile, '.config.json')
    writeConfig(primary, { theme: 'dark' })
    writeFileSync(legacy, '')
    expect(resolveSync({ CLAUDE_CONFIG_DIR: profile })).toBe(primary)
    expect(await resolveAsync({ CLAUDE_CONFIG_DIR: profile })).toBe(primary)
    writeConfig(legacy, { theme: 'light' })
    expect(resolveSync({ CLAUDE_CONFIG_DIR: profile })).toBe(legacy)
    expect(await resolveAsync({ CLAUDE_CONFIG_DIR: profile })).toBe(legacy)
    const file = (size: number, mode = 0o600) => ({ isFile: () => true, size, mode })
    expect(shouldPreferLegacyClaudeConfig(file(16), file(32), () => false)).toBe(false)
    expect(shouldPreferLegacyClaudeConfig(file(0, 0o444), null, () => true)).toBe(false)
    mkdirSync(join(root, '.claude'))
    writeConfig(join(root, '.claude', '.config.json'), { theme: 'legacy' })
    expect(resolveSync({ CLAUDE_CONFIG_DIR: '' })).toBe(join(root, '.claude.json'))
    expect(await resolveAsync({ CLAUDE_CONFIG_DIR: '' })).toBe(join(root, '.claude.json'))
  })
})
