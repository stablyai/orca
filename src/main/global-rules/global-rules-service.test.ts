import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collapseHomeDisplayPath, resolveGlobalRulesTargetPath } from './global-rules-paths'
import { mergeImportedRules } from './global-rules-merge'
import { rollbackPlacedEntryOrThrow } from './global-rules-place'
import {
  readGlobalRulesManifest,
  sha256Buffer,
  writeGlobalRulesManifest
} from './global-rules-manifest'
import {
  linkGlobalRulesTarget,
  readGlobalRulesState,
  saveGlobalRulesContent,
  unlinkGlobalRulesTarget
} from './global-rules-service'

const roots: string[] = []

function canCreateFileSymlinks(): boolean {
  const probeDir = mkdtempSync(join(tmpdir(), 'orca-symlink-probe-'))
  try {
    const target = join(probeDir, 'target')
    const link = join(probeDir, 'link')
    writeFileSync(target, 'ok', 'utf8')
    symlinkSync(target, link, 'file')
    return true
  } catch {
    return false
  } finally {
    rmSync(probeDir, { recursive: true, force: true })
  }
}

const itWithSymlinks = it.runIf(canCreateFileSymlinks())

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
    expect(
      collapseHomeDisplayPath(
        '\\\\?\\C:\\Users\\alice\\.codex\\AGENTS.md',
        'C:\\Users\\alice',
        'win32'
      )
    ).toBe('~/.codex/AGENTS.md')
    expect(collapseHomeDisplayPath('C:\\.codex\\AGENTS.md', 'C:\\', 'win32')).toBe(
      '~/.codex/AGENTS.md'
    )
  })
})

describe('global-rules-service', () => {
  itWithSymlinks(
    'creates canonical ~/.agents/AGENTS.md, links and unlinks via symlink while preserving canonical content',
    async () => {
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
    }
  )

  itWithSymlinks(
    'refuses to overwrite or unlink an existing user-owned file, and backs up before import/replace',
    async () => {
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

      await expect(linkGlobalRulesTarget('claude', 'refuse', deps)).rejects.toThrow(
        /already exists/i
      )
      await expect(unlinkGlobalRulesTarget('claude', deps)).rejects.toThrow(/not managed by Orca/i)
      expect(readFileSync(claudeFile, 'utf8')).toBe('User rule: prefer concise answers.\n')

      const imported = await linkGlobalRulesTarget('claude', 'import-and-replace', deps)
      expect(imported.backupPath).toMatch(/claude-2026-12-07T12-00-00-000Z-[0-9a-f]+\.md$/)
      expect(readFileSync(imported.backupPath!, 'utf8')).toBe(
        'User rule: prefer concise answers.\n'
      )
      expect(lstatSync(claudeFile).isSymbolicLink()).toBe(true)
      expect(readFileSync(join(homeDir, '.agents', 'AGENTS.md'), 'utf8')).toBe(
        'Shared rule: use strict TypeScript.\n\n<!-- Imported from ~/.claude/CLAUDE.md -->\nUser rule: prefer concise answers.\n'
      )

      mkdirSync(join(homeDir, '.codex'), { recursive: true })
      const codexFile = join(homeDir, '.codex', 'AGENTS.md')
      writeFileSync(codexFile, 'Throwaway codex rule.\n', 'utf8')
      const replaced = await linkGlobalRulesTarget('codex', 'backup-and-replace', deps)
      expect(replaced.backupPath).toMatch(/codex-2026-12-07T12-00-00-000Z-[0-9a-f]+\.md$/)
      expect(readFileSync(replaced.backupPath!, 'utf8')).toBe('Throwaway codex rule.\n')
      expect(readFileSync(join(homeDir, '.agents', 'AGENTS.md'), 'utf8')).not.toContain(
        'Throwaway codex rule.'
      )

      // Same-timestamp second backup for the same target must create a distinct file.
      await unlinkGlobalRulesTarget('codex', deps)
      writeFileSync(codexFile, 'Second codex rule.\n', 'utf8')
      const replacedAgain = await linkGlobalRulesTarget('codex', 'backup-and-replace', deps)
      expect(replacedAgain.backupPath).not.toBe(replaced.backupPath)
      expect(readFileSync(replaced.backupPath!, 'utf8')).toBe('Throwaway codex rule.\n')
      expect(readFileSync(replacedAgain.backupPath!, 'utf8')).toBe('Second codex rule.\n')
      expect(readdirSync(join(homeDir, '.agents', '.orca-rule-backups'))).toHaveLength(3)
    }
  )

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

  itWithSymlinks(
    'preserves a user dotfiles symlink, its mode, and refuses to create a cycle with a canonical alias',
    async () => {
      const homeDir = makeHome()
      const dotfilesDir = join(homeDir, 'dotfiles')
      mkdirSync(dotfilesDir, { recursive: true })
      const dotfilesFile = join(dotfilesDir, 'AGENTS.md')
      writeFileSync(dotfilesFile, 'Do not run tests.\n', 'utf8')
      if (process.platform !== 'win32') {
        chmodSync(dotfilesFile, 0o600)
      }
      mkdirSync(join(homeDir, '.agents'), { recursive: true })
      const canonical = join(homeDir, '.agents', 'AGENTS.md')
      symlinkSync(dotfilesFile, canonical)

      await saveGlobalRulesContent('updated via orca\n', { homeDir, env: {} })
      expect(lstatSync(canonical).isSymbolicLink()).toBe(true)
      expect(readFileSync(dotfilesFile, 'utf8')).toBe('updated via orca\n')
      if (process.platform !== 'win32') {
        expect(statSync(dotfilesFile).mode & 0o777).toBe(0o600)
      }

      // CODEX_HOME pointing at the canonical symlink's referent must be recognized as a canonical alias.
      const aliasDeps = { homeDir, env: { CODEX_HOME: dotfilesDir } }
      const state = await readGlobalRulesState(aliasDeps)
      const codexRow = state.targets.find((t) => t.id === 'codex')
      expect(codexRow?.status).toBe('linked')
      expect(codexRow?.linkMode).toBe('canonical')
      await linkGlobalRulesTarget('codex', 'backup-and-replace', aliasDeps)
      expect(lstatSync(dotfilesFile).isSymbolicLink()).toBe(false)
      expect(readFileSync(dotfilesFile, 'utf8')).toBe('updated via orca\n')
    }
  )

  itWithSymlinks(
    'preserves intermediate symlinks for multi-hop dangling canonical chains and refuses to unlink non-Orca symlink chains',
    async () => {
      const homeDir = makeHome()
      const dotfilesDir = join(homeDir, 'dotfiles')
      const profilesDir = join(dotfilesDir, 'profiles')
      mkdirSync(profilesDir, { recursive: true })
      const finalFile = join(profilesDir, 'work.md')
      const intermediate = join(dotfilesDir, 'current.md')
      symlinkSync(finalFile, intermediate)
      mkdirSync(join(homeDir, '.agents'), { recursive: true })
      const canonical = join(homeDir, '.agents', 'AGENTS.md')
      symlinkSync(intermediate, canonical)

      await saveGlobalRulesContent('chain rules\n', { homeDir, env: {} })
      expect(lstatSync(intermediate).isSymbolicLink()).toBe(true)
      expect(readFileSync(finalFile, 'utf8')).toBe('chain rules\n')

      // If canonical -> codex -> dotfiles, unlinking codex must be refused so canonical is not left dangling.
      const codexDir = join(homeDir, '.codex')
      mkdirSync(codexDir, { recursive: true })
      const codexLink = join(codexDir, 'AGENTS.md')
      symlinkSync(finalFile, codexLink)
      rmSync(canonical)
      symlinkSync(codexLink, canonical)

      const state = await readGlobalRulesState({ homeDir, env: {} })
      expect(state.targets.find((t) => t.id === 'codex')?.linkMode).toBe('canonical')
      await expect(unlinkGlobalRulesTarget('codex', { homeDir, env: {} })).rejects.toThrow(
        /does not link to/i
      )
      expect(lstatSync(codexLink).isSymbolicLink()).toBe(true)
    }
  )

  it('restores the existing target when replacement placement fails and does not duplicate on retry', async () => {
    const homeDir = makeHome()
    let fail = true
    const flakySymlink = async (): Promise<void> => {
      if (fail) {
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
      }
      throw Object.assign(new Error('no symlink'), { code: 'EPERM' })
    }
    const deps = { homeDir, env: {}, symlinkFn: flakySymlink }
    await saveGlobalRulesContent('Do not run tests.\n', deps)
    mkdirSync(join(homeDir, '.claude'), { recursive: true })
    const claudeFile = join(homeDir, '.claude', 'CLAUDE.md')
    writeFileSync(claudeFile, 'run tests.\n', 'utf8')

    await expect(linkGlobalRulesTarget('claude', 'import-and-replace', deps)).rejects.toThrow(
      /disk full/
    )
    expect(readFileSync(claudeFile, 'utf8')).toBe('run tests.\n')
    const afterFirst = readFileSync(join(homeDir, '.agents', 'AGENTS.md'), 'utf8')
    expect(afterFirst).toContain('<!-- Imported from ~/.claude/CLAUDE.md -->\nrun tests.')

    fail = false
    const retried = await linkGlobalRulesTarget('claude', 'import-and-replace', deps)
    expect(retried.state.content).toBe(afterFirst)
    if (process.platform !== 'win32') {
      expect(statSync(retried.backupPath!).mode & 0o777).toBe(0o600)
    }
  })

  it('skips refreshing managed copies when the target env path changes', async () => {
    const homeDir = makeHome()
    const epermSymlink = async (): Promise<void> => {
      throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
    }
    const oldDeps = { homeDir, env: {}, symlinkFn: epermSymlink }
    await saveGlobalRulesContent('v1\n', oldDeps)
    await linkGlobalRulesTarget('codex', 'refuse', oldDeps)
    const oldCodexFile = join(homeDir, '.codex', 'AGENTS.md')
    expect(readFileSync(oldCodexFile, 'utf8')).toBe('v1\n')

    const newCodexDir = join(homeDir, 'custom-codex')
    const newDeps = { homeDir, env: { CODEX_HOME: newCodexDir }, symlinkFn: epermSymlink }
    await saveGlobalRulesContent('v2\n', newDeps)
    expect(readFileSync(oldCodexFile, 'utf8')).toBe('v1\n')
  })

  itWithSymlinks(
    'resolves dangling relative canonical symlinks from the real parent directory',
    async () => {
      const homeDir = makeHome()
      const dotfilesConfig = join(homeDir, 'dotfiles', 'config')
      const dotfilesProfiles = join(homeDir, 'dotfiles', 'profiles')
      mkdirSync(dotfilesConfig, { recursive: true })
      mkdirSync(dotfilesProfiles, { recursive: true })
      symlinkSync(dotfilesConfig, join(homeDir, '.agents'))
      symlinkSync('../profiles/work.md', join(dotfilesConfig, 'AGENTS.md'))

      const saved = await saveGlobalRulesContent('real parent rule\n', { homeDir, env: {} })
      expect(saved.exists).toBe(true)
      expect(saved.content).toBe('real parent rule\n')
      expect(readFileSync(join(dotfilesProfiles, 'work.md'), 'utf8')).toBe('real parent rule\n')
      expect(existsSync(join(homeDir, 'profiles', 'work.md'))).toBe(false)
    }
  )

  it('does not treat fenced markdown examples as completed imports while keeping real retries idempotent', () => {
    const fencedExample = [
      '# Rules',
      '',
      '```markdown',
      '',
      '<!-- Imported from ~/.claude/CLAUDE.md -->',
      'Always write tests.',
      '',
      '```'
    ].join('\n')

    const merged = mergeImportedRules(fencedExample, 'Always write tests.\n', '~/.claude/CLAUDE.md')
    expect(merged).toBe(
      `${fencedExample}\n\n<!-- Imported from ~/.claude/CLAUDE.md -->\nAlways write tests.\n`
    )
    expect(mergeImportedRules(merged, 'Always write tests.\n', '~/.claude/CLAUDE.md')).toBe(merged)

    const withInlineCommentCode = [
      '# Rules',
      'Use `<!--` and `` `<!--` `` for HTML comments.',
      '',
      '<!-- Imported from ~/.claude/CLAUDE.md -->',
      'Always write tests.'
    ].join('\n')
    expect(
      mergeImportedRules(withInlineCommentCode, 'Always write tests.\n', '~/.claude/CLAUDE.md')
    ).toBe(withInlineCommentCode)

    const withRealComment = [
      '# Rules',
      '<!--',
      '',
      '<!-- Imported from ~/.claude/CLAUDE.md -->',
      'Always write tests.',
      '',
      '-->'
    ].join('\n')
    expect(
      mergeImportedRules(withRealComment, 'Always write tests.\n', '~/.claude/CLAUDE.md')
    ).toBe(
      `${withRealComment}\n\n<!-- Imported from ~/.claude/CLAUDE.md -->\nAlways write tests.\n`
    )
  })

  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)(
    'promotes a verified pending copy hash before staging the next revision',
    async () => {
      const homeDir = makeHome()
      const epermSymlink = async (): Promise<void> => {
        throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
      }
      const deps = { homeDir, env: {}, symlinkFn: epermSymlink }
      await saveGlobalRulesContent('v1\n', deps)
      await linkGlobalRulesTarget('gemini', 'refuse', deps)

      const geminiDir = join(homeDir, '.gemini')
      const geminiFile = join(geminiDir, 'GEMINI.md')
      const manifestPath = join(homeDir, '.agents', '.orca-rule-links.json')
      writeFileSync(geminiFile, 'v2\n', 'utf8')
      await writeGlobalRulesManifest(manifestPath, {
        version: 1,
        copies: {
          gemini: {
            targetPath: geminiFile,
            sha256: sha256Buffer('v1\n'),
            pendingSha256: sha256Buffer('v2\n'),
            updatedAtMs: 1
          }
        }
      })

      chmodSync(geminiDir, 0o555)
      try {
        await expect(saveGlobalRulesContent('v3\n', deps)).rejects.toThrow()
        const interruptedManifest = await readGlobalRulesManifest(manifestPath)
        expect(interruptedManifest.copies.gemini?.sha256).toBe(sha256Buffer('v2\n'))
        expect(interruptedManifest.copies.gemini?.pendingSha256).toBe(sha256Buffer('v3\n'))
        const interruptedState = await readGlobalRulesState(deps)
        expect(interruptedState.targets.find((t) => t.id === 'gemini')?.status).toBe('stale-copy')
      } finally {
        chmodSync(geminiDir, 0o755)
      }

      const saved = await saveGlobalRulesContent('v3\n', deps)
      expect(readFileSync(geminiFile, 'utf8')).toBe('v3\n')
      expect(saved.targets.find((t) => t.id === 'gemini')?.status).toBe('copied')
      const finalManifest = await readGlobalRulesManifest(manifestPath)
      expect(finalManifest.copies.gemini?.sha256).toBe(sha256Buffer('v3\n'))
      expect(finalManifest.copies.gemini?.pendingSha256).toBeUndefined()
    }
  )

  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)(
    'reads canonical rules when ~/.agents is read-only',
    async () => {
      const homeDir = makeHome()
      const agentsDir = join(homeDir, '.agents')
      mkdirSync(agentsDir, { recursive: true })
      writeFileSync(join(agentsDir, 'AGENTS.md'), 'read-only rule\n', 'utf8')
      chmodSync(agentsDir, 0o555)
      try {
        const state = await readGlobalRulesState({ homeDir, env: {} })
        expect(state.exists).toBe(true)
        expect(state.content).toBe('read-only rule\n')
      } finally {
        chmodSync(agentsDir, 0o755)
      }
    }
  )

  it('refuses to overwrite a file created during first-time copy fallback', async () => {
    const homeDir = makeHome()
    const racingSymlink = async (_target: string, path: string): Promise<void> => {
      writeFileSync(path, 'concurrent user file\n', 'utf8')
      throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
    }
    const deps = { homeDir, env: {}, symlinkFn: racingSymlink }
    await saveGlobalRulesContent('canonical\n', deps)

    await expect(linkGlobalRulesTarget('gemini', 'refuse', deps)).rejects.toThrow(/already exists/i)
    expect(readFileSync(join(homeDir, '.gemini', 'GEMINI.md'), 'utf8')).toBe(
      'concurrent user file\n'
    )
  })

  it('preserves a concurrent replacement file during symlink rollback', async () => {
    const homeDir = makeHome()
    const targetPath = join(homeDir, 'CLAUDE.md')
    writeFileSync(targetPath, 'external replacement\n', 'utf8')

    await expect(
      rollbackPlacedEntryOrThrow(
        targetPath,
        new Error('manifest failed'),
        async (displacedPath) => {
          expect(lstatSync(displacedPath).isSymbolicLink()).toBe(false)
          return false
        }
      )
    ).rejects.toThrow(/manifest failed/)
    expect(readFileSync(targetPath, 'utf8')).toBe('external replacement\n')

    // If another writer occupies targetPath before restore, the displaced file stays preserved.
    await expect(
      rollbackPlacedEntryOrThrow(targetPath, new Error('manifest failed'), async () => {
        writeFileSync(targetPath, 'newer external file\n', 'utf8')
        return false
      })
    ).rejects.toThrow(/Preserved concurrent replacement at/)
    expect(readFileSync(targetPath, 'utf8')).toBe('newer external file\n')
    const rollbackFiles = readdirSync(homeDir).filter((name) => name.startsWith('.orca-rollback.'))
    expect(rollbackFiles).toHaveLength(1)
    expect(readFileSync(join(homeDir, rollbackFiles[0]), 'utf8')).toBe('external replacement\n')
  })
})
