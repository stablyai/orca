import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpath,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CODEX_BUNDLED_MARKETPLACES_ENTRY,
  linkSystemCodexResource,
  syncCodexGlobalInstructionsIntoManagedHome,
  syncSystemCodexResourcesIntoManagedHome
} from './codex-home-paths'
import {
  markCopiedResource,
  readCopiedResourceSource
} from './codex-managed-home-resource-copy-marker'

vi.mock('node:fs/promises', { spy: true })

const roots: string[] = []

function makeRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-codex-resource-links-')))
  roots.push(root)
  return root
}

function snapshotTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )) {
      const full = join(current, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        walk(full, rel)
      } else {
        out[rel] = readFileSync(full, 'base64')
      }
    }
  }
  walk(dir, '')
  return out
}

function seedFolder(root: string, name: string, entries: Record<string, string>): string {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  for (const [rel, content] of Object.entries(entries)) {
    const full = join(dir, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content, 'utf-8')
  }
  return dir
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('syncSystemCodexResourcesIntoManagedHome source switching', () => {
  it('moves any mix of links and marked copies from A and B onto C while leaving A, B, and private entries intact', async () => {
    const root = makeRoot()
    const folderA = seedFolder(root, 'home-a', {
      'skills/a-skill/SKILL.md': 'skill A\n',
      'hooks/a-hook.sh': 'echo A\n',
      'prompts/a.md': 'prompt A\n',
      [`${CODEX_BUNDLED_MARKETPLACES_ENTRY}/openai-bundled/manifest.json`]: '{"from":"A"}\n',
      'AGENTS.md': 'instructions A\n',
      'rules/global.rules': 'rule A\n'
    })
    const folderB = seedFolder(root, 'home-b', {
      'plugins/b-plugin/index.json': '{"from":"B"}\n',
      'themes/b.json': '{"theme":"B"}\n',
      'AGENTS.md': 'instructions B\n'
    })
    const folderC = seedFolder(root, 'home-c', {
      'skills/c-skill/SKILL.md': 'skill C\n',
      'plugins/c-plugin/index.json': '{"from":"C"}\n',
      'themes/c.json': '{"theme":"C"}\n',
      [`${CODEX_BUNDLED_MARKETPLACES_ENTRY}/openai-bundled/manifest.json`]: '{"from":"C"}\n',
      'AGENTS.md': 'instructions C\n',
      'rules/global.rules': 'rule C\n'
    })
    const snapA = snapshotTree(folderA)
    const snapB = snapshotTree(folderB)

    const managed = join(root, 'managed')
    mkdirSync(join(managed, '.tmp'), { recursive: true })
    mkdirSync(join(managed, 'profile-v2'), { recursive: true })
    writeFileSync(join(managed, 'profile-v2', 'private.json'), '{"mine":true}\n', 'utf-8')
    mkdirSync(join(managed, 'rules'), { recursive: true })
    writeFileSync(join(managed, 'rules', 'default.rules'), 'account rule\n', 'utf-8')
    writeFileSync(join(managed, 'rules', '_orca-global-global.rules'), 'rule A\n', 'utf-8')

    // Mix: junctions/symlinks to A, dangling link, marked copies from A and B.
    symlinkSync(join(folderA, 'skills'), join(managed, 'skills'), 'junction')
    symlinkSync(join(folderA, 'hooks'), join(managed, 'hooks'), 'junction')
    symlinkSync(
      join(folderA, CODEX_BUNDLED_MARKETPLACES_ENTRY),
      join(managed, CODEX_BUNDLED_MARKETPLACES_ENTRY),
      'junction'
    )
    symlinkSync(join(root, 'deleted-home', 'themes'), join(managed, 'themes'), 'junction')
    cpSync(join(folderB, 'plugins'), join(managed, 'plugins'), { recursive: true })
    markCopiedResource(managed, 'plugins', join(folderB, 'plugins'))
    cpSync(join(folderA, 'prompts'), join(managed, 'prompts'), { recursive: true })
    markCopiedResource(managed, 'prompts', join(folderA, 'prompts'))
    cpSync(join(folderA, 'AGENTS.md'), join(managed, 'AGENTS.md'))
    markCopiedResource(managed, 'AGENTS.md', join(folderA, 'AGENTS.md'))

    await syncSystemCodexResourcesIntoManagedHome(managed, folderC)

    // Every directory slot present in C resolves to C (junction on Windows, symlink on POSIX).
    for (const slot of ['skills', 'plugins', 'themes', CODEX_BUNDLED_MARKETPLACES_ENTRY]) {
      expect(lstatSync(join(managed, slot)).isSymbolicLink()).toBe(true)
      expect(realpathSync(join(managed, slot))).toBe(join(folderC, slot))
    }
    // AGENTS.md is linked on POSIX or marked fallback copy of C on unprivileged Windows.
    expect(readFileSync(join(managed, 'AGENTS.md'), 'utf-8')).toBe('instructions C\n')
    if (lstatSync(join(managed, 'AGENTS.md')).isSymbolicLink()) {
      expect(realpathSync(join(managed, 'AGENTS.md'))).toBe(join(folderC, 'AGENTS.md'))
      expect(await readCopiedResourceSource(managed, 'AGENTS.md')).toBeNull()
    } else {
      expect(await readCopiedResourceSource(managed, 'AGENTS.md')).toBe(join(folderC, 'AGENTS.md'))
    }
    // Slots absent in C are removed regardless of whether they came from A or B.
    expect(existsSync(join(managed, 'hooks'))).toBe(false)
    expect(existsSync(join(managed, 'prompts'))).toBe(false)
    expect(await readCopiedResourceSource(managed, 'prompts')).toBeNull()
    expect(await readCopiedResourceSource(managed, 'plugins')).toBeNull()
    // Real user entries and account rules survive untouched; global rules follow C.
    expect(readFileSync(join(managed, 'profile-v2', 'private.json'), 'utf-8')).toBe(
      '{"mine":true}\n'
    )
    expect(readFileSync(join(managed, 'rules', 'default.rules'), 'utf-8')).toBe('account rule\n')
    expect(readFileSync(join(managed, 'rules', '_orca-global-global.rules'), 'utf-8')).toBe(
      'rule C\n'
    )
    // Source folders A and B are byte-identical.
    expect(snapshotTree(folderA)).toEqual(snapA)
    expect(snapshotTree(folderB)).toEqual(snapB)
  })

  it('re-derives copy-fallback resources from A/B onto C, including matching-content AGENTS.md and removals', async () => {
    const root = makeRoot()
    const folderA = seedFolder(root, 'copy-a', {
      'AGENTS.md': 'same instructions\n',
      'plugins/a.json': '{"from":"A"}\n'
    })
    const folderB = seedFolder(root, 'copy-b', {
      'prompts/b.md': 'prompt B\n'
    })
    const folderC = seedFolder(root, 'copy-c', {
      'AGENTS.md': 'same instructions\n',
      'plugins/c.json': '{"from":"C"}\n'
    })
    const snapA = snapshotTree(folderA)
    const snapB = snapshotTree(folderB)
    const managed = join(root, 'managed-copy')
    mkdirSync(managed, { recursive: true })

    await syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: folderA,
      managedHomePath: managed
    })
    await linkSystemCodexResource(folderA, managed, 'plugins', { preferCopy: true })
    await linkSystemCodexResource(folderB, managed, 'prompts', { preferCopy: true })

    // Re-run with C in copy-fallback mode.
    await syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: folderC,
      managedHomePath: managed
    })
    await linkSystemCodexResource(folderC, managed, 'plugins', { preferCopy: true })
    await linkSystemCodexResource(folderC, managed, 'prompts', { preferCopy: true })

    expect(lstatSync(join(managed, 'AGENTS.md')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(managed, 'AGENTS.md'), 'utf-8')).toBe('same instructions\n')
    expect(await readCopiedResourceSource(managed, 'AGENTS.md')).toBe(join(folderC, 'AGENTS.md'))
    expect(lstatSync(join(managed, 'plugins')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(managed, 'plugins', 'c.json'), 'utf-8')).toBe('{"from":"C"}\n')
    expect(existsSync(join(managed, 'plugins', 'a.json'))).toBe(false)
    expect(await readCopiedResourceSource(managed, 'plugins')).toBe(join(folderC, 'plugins'))
    expect(existsSync(join(managed, 'prompts'))).toBe(false)
    expect(await readCopiedResourceSource(managed, 'prompts')).toBeNull()
    expect(snapshotTree(folderA)).toEqual(snapA)
    expect(snapshotTree(folderB)).toEqual(snapB)
  })

  it.skipIf(process.platform === 'win32')(
    'keeps a matching win32 junction target with a trailing backslash without recreating it',
    async () => {
      const root = makeRoot()
      const folderA = seedFolder(root, 'win-home', {
        'skills/s/SKILL.md': 'skill\n'
      })
      const managed = join(root, 'win-managed')
      mkdirSync(managed, { recursive: true })
      const sourceSkills = join(folderA, 'skills')
      const targetSkills = join(managed, 'skills')
      const junctionReadlink = `\\\\?\\${sourceSkills}\\`
      symlinkSync(junctionReadlink, targetSkills)

      vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
      await linkSystemCodexResource(folderA, managed, 'skills')

      // Must match and leave the existing link untouched rather than unlinking and recreating it.
      expect(readlinkSync(targetSkills)).toBe(junctionReadlink)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'does nothing when source and managed homes resolve to the same canonical folder',
    async () => {
      const root = makeRoot()
      const dotfiles = seedFolder(root, 'dotfiles', {
        'AGENTS.md': 'my dotfiles instructions\n'
      })
      const realHome = join(root, 'real-home')
      mkdirSync(realHome, { recursive: true })
      symlinkSync(join(dotfiles, 'AGENTS.md'), join(realHome, 'AGENTS.md'))
      const aliasHome = join(root, 'alias-home')
      symlinkSync(realHome, aliasHome)

      await linkSystemCodexResource(realHome, aliasHome, 'AGENTS.md')
      await syncSystemCodexResourcesIntoManagedHome(aliasHome, realHome)

      expect(readlinkSync(join(realHome, 'AGENTS.md'))).toBe(join(dotfiles, 'AGENTS.md'))
      expect(readFileSync(join(realHome, 'AGENTS.md'), 'utf-8')).toBe('my dotfiles instructions\n')
    }
  )

  it('still links resources when native realpath fails on the volume', async () => {
    const root = makeRoot()
    const source = seedFolder(root, 'ramdisk-source', {
      'skills/a/SKILL.md': 'skill\n',
      'AGENTS.md': 'instructions\n'
    })
    const managed = join(root, 'ramdisk-managed')
    mkdirSync(managed, { recursive: true })

    const nativeError = Object.assign(new Error('native realpath unsupported'), {
      code: 'UNKNOWN'
    })
    vi.mocked(fsPromises.realpath).mockRejectedValue(nativeError)
    type RealpathCallback = (err: NodeJS.ErrnoException | null, resolvedPath: string) => void
    vi.spyOn(realpath, 'native').mockImplementation(
      (
        _path,
        optionsOrCallback:
          | RealpathCallback
          | string
          | { encoding?: string | null }
          | null
          | undefined,
        maybeCallback?: RealpathCallback
      ) => {
        const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback
        callback?.(nativeError, '')
      }
    )

    try {
      await syncSystemCodexResourcesIntoManagedHome(managed, source)
    } finally {
      vi.mocked(fsPromises.realpath).mockRestore()
    }

    expect(lstatSync(join(managed, 'skills')).isSymbolicLink()).toBe(true)
    expect(realpathSync(join(managed, 'skills'))).toBe(join(source, 'skills'))
    expect(readFileSync(join(managed, 'AGENTS.md'), 'utf-8')).toBe('instructions\n')
  })

  it.skipIf(process.platform === 'win32')(
    'treats a symlink-plus-parent alias as the same canonical folder without removing links',
    async () => {
      const root = makeRoot()
      const ext = seedFolder(root, 'ext', {
        'AGENTS.md': 'rules\n'
      })
      const child = join(root, 'physical', 'child')
      const managed = join(root, 'physical', 'managed')
      mkdirSync(child, { recursive: true })
      mkdirSync(managed, { recursive: true })
      symlinkSync(child, join(root, 'pivot'))
      symlinkSync('pivot/../managed', join(root, 'source'))
      symlinkSync(join(ext, 'AGENTS.md'), join(managed, 'AGENTS.md'))

      await syncSystemCodexResourcesIntoManagedHome(managed, join(root, 'source'))

      expect(readlinkSync(join(managed, 'AGENTS.md'))).toBe(join(ext, 'AGENTS.md'))
      expect(readFileSync(join(ext, 'AGENTS.md'), 'utf-8')).toBe('rules\n')
    }
  )

  it('leaves source entries untouched when a managed parent is a link into source or managed resolves inside source', async () => {
    const root = makeRoot()
    const cache = seedFolder(root, 'cache', {
      keep: 'ok\n'
    })
    const source = seedFolder(root, 'source', {
      'skills/s/SKILL.md': 'skill\n'
    })
    mkdirSync(join(source, '.tmp'), { recursive: true })
    const managed = join(root, 'managed')
    mkdirSync(managed, { recursive: true })
    symlinkSync(cache, join(source, CODEX_BUNDLED_MARKETPLACES_ENTRY), 'junction')
    symlinkSync(join(source, '.tmp'), join(managed, '.tmp'), 'junction')

    await syncSystemCodexResourcesIntoManagedHome(managed, source)

    expect(lstatSync(join(source, CODEX_BUNDLED_MARKETPLACES_ENTRY)).isSymbolicLink()).toBe(true)
    expect(realpathSync(join(source, CODEX_BUNDLED_MARKETPLACES_ENTRY))).toBe(cache)
    expect(readFileSync(join(cache, 'keep'), 'utf-8')).toBe('ok\n')

    const nestedManaged = join(source, 'nested-managed')
    mkdirSync(nestedManaged, { recursive: true })
    symlinkSync(cache, join(nestedManaged, 'skills'), 'junction')

    await syncSystemCodexResourcesIntoManagedHome(nestedManaged, source)

    expect(lstatSync(join(nestedManaged, 'skills')).isSymbolicLink()).toBe(true)
    expect(realpathSync(join(nestedManaged, 'skills'))).toBe(cache)
  })
})
