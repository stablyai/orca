import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveGlobalRulesTargetPath } from './global-rules-paths'
import {
  linkGlobalRulesTarget,
  readGlobalRulesState,
  saveGlobalRulesContent,
  unlinkGlobalRulesTarget
} from './global-rules-service'

const roots: string[] = []

function makeHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-global-rules-'))
  roots.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('global-rules-paths', () => {
  it('honors agent-specific home environment overrides on POSIX and Windows', () => {
    expect(
      resolveGlobalRulesTargetPath(
        'claude',
        '/home/alice',
        { CLAUDE_CONFIG_DIR: '/opt/claude' },
        'linux'
      )
    ).toBe('/opt/claude/CLAUDE.md')
    expect(
      resolveGlobalRulesTargetPath(
        'codex',
        '/home/alice',
        { CODEX_HOME: '~/custom-codex' },
        'linux'
      )
    ).toBe('/home/alice/custom-codex/AGENTS.md')
    expect(
      resolveGlobalRulesTargetPath(
        'opencode',
        '/home/alice',
        { XDG_CONFIG_HOME: '/home/alice/.xdg' },
        'linux'
      )
    ).toBe('/home/alice/.xdg/opencode/AGENTS.md')
    expect(
      resolveGlobalRulesTargetPath(
        'opencode',
        '/home/alice',
        { OPENCODE_CONFIG_DIR: '/etc/opencode', XDG_CONFIG_HOME: '/ignored' },
        'linux'
      )
    ).toBe('/etc/opencode/AGENTS.md')
    expect(resolveGlobalRulesTargetPath('claude', 'C:\\Users\\alice', {}, 'win32')).toBe(
      'C:\\Users\\alice\\.claude\\CLAUDE.md'
    )
    expect(
      resolveGlobalRulesTargetPath(
        'copilot',
        'C:\\Users\\alice',
        { COPILOT_HOME: 'D:\\copilot' },
        'win32'
      )
    ).toBe('D:\\copilot\\copilot-instructions.md')
  })
})

describe('global-rules-service', () => {
  it('creates canonical ~/.agents/AGENTS.md, links and unlinks via symlink while preserving canonical content', async () => {
    const homeDir = makeHome()
    const deps = { homeDir, env: {}, detectedAgents: ['claude', 'codex'] as const }

    const saved = await saveGlobalRulesContent('# Rules\nAlways run tests.\n', deps)
    expect(saved.exists).toBe(true)
    expect(saved.content).toBe('# Rules\nAlways run tests.\n')
    expect(readFileSync(join(homeDir, '.agents', 'AGENTS.md'), 'utf8')).toBe(
      '# Rules\nAlways run tests.\n'
    )

    const linked = await linkGlobalRulesTarget('claude', 'refuse', deps)
    const claudeFile = join(homeDir, '.claude', 'CLAUDE.md')
    expect(lstatSync(claudeFile).isSymbolicLink()).toBe(true)
    expect(readFileSync(claudeFile, 'utf8')).toBe('# Rules\nAlways run tests.\n')
    expect(linked.state.targets.find((t) => t.id === 'claude')?.status).toBe('linked')

    const unlinked = await unlinkGlobalRulesTarget('claude', deps)
    expect(existsSync(claudeFile)).toBe(false)
    expect(unlinked.state.targets.find((t) => t.id === 'claude')?.status).toBe('unlinked')
    expect(readFileSync(join(homeDir, '.agents', 'AGENTS.md'), 'utf8')).toBe(
      '# Rules\nAlways run tests.\n'
    )
  })

  it('refuses to overwrite or unlink an existing user-owned file, and backs up before import/replace', async () => {
    const homeDir = makeHome()
    const deps = {
      homeDir,
      env: {},
      now: () => new Date('2026-12-07T12:00:00.000Z')
    }

    mkdirSync(join(homeDir, '.claude'), { recursive: true })
    const claudeFile = join(homeDir, '.claude', 'CLAUDE.md')
    writeFileSync(claudeFile, 'User rule: prefer concise answers.\n', 'utf8')
    await saveGlobalRulesContent('Shared rule: use strict TypeScript.\n', deps)

    const before = await readGlobalRulesState(deps)
    const claudeRow = before.targets.find((t) => t.id === 'claude')
    expect(claudeRow?.status).toBe('conflict')
    expect(claudeRow?.conflictPreview).toBe('User rule: prefer concise answers.')

    await expect(linkGlobalRulesTarget('claude', 'refuse', deps)).rejects.toThrow(/already exists/i)
    await expect(unlinkGlobalRulesTarget('claude', deps)).rejects.toThrow(/not managed by Orca/i)
    expect(readFileSync(claudeFile, 'utf8')).toBe('User rule: prefer concise answers.\n')

    const imported = await linkGlobalRulesTarget('claude', 'import-and-replace', deps)
    expect(imported.backupPath).toBe(
      join(homeDir, '.agents', '.orca-rule-backups', 'claude-2026-12-07T12-00-00-000Z.md')
    )
    expect(readFileSync(imported.backupPath!, 'utf8')).toBe('User rule: prefer concise answers.\n')
    expect(lstatSync(claudeFile).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(homeDir, '.agents', 'AGENTS.md'), 'utf8')).toBe(
      'Shared rule: use strict TypeScript.\n\n<!-- Imported from ~/.claude/CLAUDE.md -->\nUser rule: prefer concise answers.\n'
    )

    mkdirSync(join(homeDir, '.codex'), { recursive: true })
    const codexFile = join(homeDir, '.codex', 'AGENTS.md')
    writeFileSync(codexFile, 'Throwaway codex rule.\n', 'utf8')
    const replaced = await linkGlobalRulesTarget('codex', 'backup-and-replace', deps)
    expect(replaced.backupPath).toBe(
      join(homeDir, '.agents', '.orca-rule-backups', 'codex-2026-12-07T12-00-00-000Z.md')
    )
    expect(readFileSync(replaced.backupPath!, 'utf8')).toBe('Throwaway codex rule.\n')
    expect(readFileSync(join(homeDir, '.agents', 'AGENTS.md'), 'utf8')).not.toContain(
      'Throwaway codex rule.'
    )
    expect(readdirSync(join(homeDir, '.agents', '.orca-rule-backups')).sort()).toEqual([
      'claude-2026-12-07T12-00-00-000Z.md',
      'codex-2026-12-07T12-00-00-000Z.md'
    ])
  })

  it('tracks Windows copy-fallback ownership, refreshes unmodified copies, and refuses to clobber user edits', async () => {
    const homeDir = makeHome()
    const epermSymlink = async (): Promise<void> => {
      const error = Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
      throw error
    }
    const deps = { homeDir, env: {}, symlinkFn: epermSymlink }

    await saveGlobalRulesContent('v1 rules\n', deps)
    const linked = await linkGlobalRulesTarget('gemini', 'refuse', deps)
    const geminiFile = join(homeDir, '.gemini', 'GEMINI.md')

    expect(lstatSync(geminiFile).isSymbolicLink()).toBe(false)
    expect(readFileSync(geminiFile, 'utf8')).toBe('v1 rules\n')
    expect(linked.state.targets.find((t) => t.id === 'gemini')?.status).toBe('copied')

    const updated = await saveGlobalRulesContent('v2 rules\n', deps)
    expect(readFileSync(geminiFile, 'utf8')).toBe('v2 rules\n')
    expect(updated.targets.find((t) => t.id === 'gemini')?.status).toBe('copied')

    // External user edit breaks ownership hash -> must be treated as conflict, never overwritten or deleted.
    writeFileSync(geminiFile, 'manual user override\n', 'utf8')
    const afterUserEdit = await saveGlobalRulesContent('v3 rules\n', deps)
    expect(readFileSync(geminiFile, 'utf8')).toBe('manual user override\n')
    expect(afterUserEdit.targets.find((t) => t.id === 'gemini')?.status).toBe('conflict')
    await expect(unlinkGlobalRulesTarget('gemini', deps)).rejects.toThrow(/not managed by Orca/i)
  })

  it('preserves a user dotfiles symlink when saving ~/.agents/AGENTS.md', async () => {
    const homeDir = makeHome()
    const dotfilesFile = join(homeDir, 'dotfiles-AGENTS.md')
    writeFileSync(dotfilesFile, 'initial\n', 'utf8')
    mkdirSync(join(homeDir, '.agents'), { recursive: true })
    const canonical = join(homeDir, '.agents', 'AGENTS.md')
    symlinkSync(dotfilesFile, canonical)

    await saveGlobalRulesContent('updated via orca\n', { homeDir, env: {} })
    expect(lstatSync(canonical).isSymbolicLink()).toBe(true)
    expect(readFileSync(dotfilesFile, 'utf8')).toBe('updated via orca\n')
  })
})
