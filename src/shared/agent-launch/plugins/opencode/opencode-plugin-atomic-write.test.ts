import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync
} from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as retryOps from '../../../file-write/windows-retry-file-operations'
import {
  resolveCanonicalPluginWritePath,
  writeCanonicalOpenCodePluginAtomically,
  writeOverlayOpenCodePluginAtomically
} from './opencode-plugin-atomic-write'

type WriteFileSyncFn = typeof NodeFs.writeFileSync

const { fsMock } = vi.hoisted(() => {
  let realWrite: WriteFileSyncFn | undefined
  return {
    fsMock: {
      writeFileSync: vi.fn(),
      getRealWrite: (): WriteFileSyncFn | undefined => realWrite,
      setRealWrite: (fn: WriteFileSyncFn): void => {
        realWrite = fn
      }
    }
  }
})

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  fsMock.setRealWrite(actual.writeFileSync)
  fsMock.writeFileSync.mockImplementation((...args: Parameters<WriteFileSyncFn>) =>
    actual.writeFileSync(...args)
  )
  return {
    ...actual,
    writeFileSync: fsMock.writeFileSync
  }
})

afterEach(() => {
  const realWrite = fsMock.getRealWrite()
  if (realWrite) {
    fsMock.writeFileSync.mockImplementation((...args: Parameters<WriteFileSyncFn>) =>
      realWrite(...args)
    )
  }
  vi.restoreAllMocks()
})

describe('opencode-plugin-atomic-write', () => {
  it('preserves symlink and updates underlying target in canonical mode', () => {
    if (process.platform === 'win32') {
      return
    }
    const realWrite = fsMock.getRealWrite()
    expect(realWrite).toBeDefined()
    if (!realWrite) {
      return
    }

    const testDir = mkdtempSync(join(tmpdir(), 'opencode-canonical-symlink-'))
    const pluginsDir = join(testDir, 'plugins')
    mkdirSync(pluginsDir, { recursive: true })
    const realFile = join(testDir, 'dotfiles-plugin.js')
    const linkFile = join(pluginsDir, 'orca-opencode-status.js')

    realWrite(realFile, 'initial content', 'utf8')
    symlinkSync(realFile, linkFile)

    expect(resolveCanonicalPluginWritePath(linkFile)).toBe(realpathSync.native(realFile))

    writeCanonicalOpenCodePluginAtomically(linkFile, 'updated content')

    expect(lstatSync(linkFile).isSymbolicLink()).toBe(true)
    expect(readFileSync(realFile, 'utf8')).toBe('updated content')
    expect(readFileSync(linkFile, 'utf8')).toBe('updated content')

    rmSync(testDir, { recursive: true, force: true })
  })

  it.skipIf(process.platform === 'win32')(
    'writes a dangling relative link inside a linked folder where the OS follows it',
    () => {
      const testDir = mkdtempSync(join(tmpdir(), 'opencode-linked-folder-'))
      mkdirSync(join(testDir, 'dot', 'orca'), { recursive: true })
      symlinkSync(join('dot', 'orca'), join(testDir, 'linked'))
      const linkFile = join(testDir, 'linked', 'config.json')
      symlinkSync(join('..', 'private', 'config.json'), linkFile)

      writeCanonicalOpenCodePluginAtomically(linkFile, 'saved')

      expect(lstatSync(linkFile).isSymbolicLink()).toBe(true)
      expect(readFileSync(linkFile, 'utf8')).toBe('saved')
      expect(readFileSync(join(testDir, 'dot', 'private', 'config.json'), 'utf8')).toBe('saved')
      expect(readdirSync(testDir).sort()).toEqual(['dot', 'linked'])

      rmSync(testDir, { recursive: true, force: true })
    }
  )

  it.skipIf(process.platform === 'win32')(
    'never overwrites another file when a dangling link climbs out of a linked or missing folder',
    () => {
      const testDir = mkdtempSync(join(tmpdir(), 'opencode-linked-parent-'))
      mkdirSync(join(testDir, 'dotfiles', 'shared'), { recursive: true })
      symlinkSync('dotfiles/shared', join(testDir, 'shared'))
      const linkFile = join(testDir, 'linked.json')
      const brokenLink = join(testDir, 'broken.json')
      symlinkSync('shared/../custom.json', linkFile)
      symlinkSync('missing/../custom.json', brokenLink)
      fsMock.getRealWrite()?.(join(testDir, 'custom.json'), 'user file')

      writeCanonicalOpenCodePluginAtomically(linkFile, 'saved')

      expect(readFileSync(linkFile, 'utf8')).toBe('saved')
      expect(readFileSync(join(testDir, 'dotfiles', 'custom.json'), 'utf8')).toBe('saved')
      expect(() => writeCanonicalOpenCodePluginAtomically(brokenLink, 'saved')).toThrow('ENOENT')
      expect(readFileSync(join(testDir, 'custom.json'), 'utf8')).toBe('user file')

      rmSync(testDir, { recursive: true, force: true })
    }
  )

  it('preserves existing file permissions when updating plugin', () => {
    if (process.platform === 'win32') {
      return
    }
    const realWrite = fsMock.getRealWrite()
    if (!realWrite) {
      return
    }
    const testDir = mkdtempSync(join(tmpdir(), 'opencode-permissions-'))
    const pluginPath = join(testDir, 'status.js')

    realWrite(pluginPath, 'old content', { encoding: 'utf8', mode: 0o600 })
    expect(statSync(pluginPath).mode & 0o777).toBe(0o600)

    writeCanonicalOpenCodePluginAtomically(pluginPath, 'new content')
    expect(readFileSync(pluginPath, 'utf8')).toBe('new content')
    expect(statSync(pluginPath).mode & 0o777).toBe(0o600)

    rmSync(testDir, { recursive: true, force: true })
  })

  it('leaves existing target intact and cleans up temp file if rename fails', () => {
    const testDir = mkdtempSync(join(tmpdir(), 'opencode-rename-fail-'))
    const pluginPath = join(testDir, 'status.js')
    const realWrite = fsMock.getRealWrite()
    if (!realWrite) {
      return
    }
    realWrite(pluginPath, 'original content', 'utf8')

    vi.spyOn(retryOps, 'renameFileWithWindowsRetry').mockImplementation(() => {
      throw new Error('EPERM: file locked')
    })

    expect(() => writeCanonicalOpenCodePluginAtomically(pluginPath, 'new content')).toThrow(
      'EPERM: file locked'
    )
    expect(readFileSync(pluginPath, 'utf8')).toBe('original content')
    expect(readdirSync(testDir).filter((name) => name.endsWith('.tmp'))).toEqual([])

    rmSync(testDir, { recursive: true, force: true })
  })

  it('replaces symlink in overlay mode without mutating user target file', () => {
    if (process.platform === 'win32') {
      return
    }
    const realWrite = fsMock.getRealWrite()
    expect(realWrite).toBeDefined()
    if (!realWrite) {
      return
    }

    const testDir = mkdtempSync(join(tmpdir(), 'opencode-overlay-symlink-'))
    const pluginsDir = join(testDir, 'overlay', 'plugins')
    mkdirSync(pluginsDir, { recursive: true })
    const userPlugin = join(testDir, 'user-plugin.js')
    const overlayPlugin = join(pluginsDir, 'orca-opencode-status.js')

    realWrite(userPlugin, 'user original source', 'utf8')
    symlinkSync(userPlugin, overlayPlugin)

    writeOverlayOpenCodePluginAtomically(overlayPlugin, 'orca status source')

    expect(lstatSync(overlayPlugin).isSymbolicLink()).toBe(false)
    expect(lstatSync(overlayPlugin).isFile()).toBe(true)
    expect(readFileSync(overlayPlugin, 'utf8')).toBe('orca status source')
    expect(readFileSync(userPlugin, 'utf8')).toBe('user original source')

    rmSync(testDir, { recursive: true, force: true })
  })

  it('throws on symlink loop without replacing intermediate symlinks', () => {
    if (process.platform === 'win32') {
      return
    }
    const testDir = mkdtempSync(join(tmpdir(), 'opencode-loop-symlinks-'))
    const linkA = join(testDir, 'link-a.js')
    const linkB = join(testDir, 'link-b.js')
    symlinkSync(linkB, linkA)
    symlinkSync(linkA, linkB)

    expect(() => writeCanonicalOpenCodePluginAtomically(linkA, 'loop content')).toThrow(
      /ELOOP|symbolic link/i
    )
    expect(lstatSync(linkA).isSymbolicLink()).toBe(true)
    expect(lstatSync(linkB).isSymbolicLink()).toBe(true)

    rmSync(testDir, { recursive: true, force: true })
  })
})
