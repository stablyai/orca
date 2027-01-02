import type * as NodeFs from 'node:fs'
import type * as NodeOs from 'node:os'
import {
  existsSync,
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
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fsHooks = vi.hoisted(
  (): {
    homedir?: string
    onBeforeSymlink?: (target: string) => void
    onBeforeCopyFile?: (dest: string) => void
    onBeforeRename?: (from: string) => void
  } => ({})
)

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: () => fsHooks.homedir || actual.homedir() }
})

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const patched = {
    ...actual,
    symlinkSync: (
      target: Parameters<typeof actual.symlinkSync>[0],
      path: Parameters<typeof actual.symlinkSync>[1],
      type?: Parameters<typeof actual.symlinkSync>[2]
    ) => {
      fsHooks.onBeforeSymlink?.(String(path))
      return actual.symlinkSync(target, path, type)
    },
    copyFileSync: (
      src: Parameters<typeof actual.copyFileSync>[0],
      dest: Parameters<typeof actual.copyFileSync>[1],
      mode?: Parameters<typeof actual.copyFileSync>[2]
    ) => {
      fsHooks.onBeforeCopyFile?.(String(dest))
      return actual.copyFileSync(src, dest, mode)
    },
    renameSync: (
      oldPath: Parameters<typeof actual.renameSync>[0],
      newPath: Parameters<typeof actual.renameSync>[1]
    ) => {
      fsHooks.onBeforeRename?.(String(oldPath))
      return actual.renameSync(oldPath, newPath)
    }
  }
  return { ...patched, default: patched }
})

import {
  syncCodexGlobalInstructionsIntoManagedHome,
  syncSystemCodexResourcesIntoManagedHome
} from './codex-home-paths'

let root: string
let source: string
let copy: string
let backup: string

const sync = (): void =>
  syncCodexGlobalInstructionsIntoManagedHome({
    systemHomePath: join(root, 'system'),
    managedHomePath: join(root, 'managed')
  })

/** Makes `root/system` the ~/.codex that the linking sync reads. */
function linkDefaultHomeToSystem(): void {
  fsHooks.homedir = join(root, 'home')
  mkdirSync(fsHooks.homedir)
  symlinkSync(
    join(root, 'system'),
    join(fsHooks.homedir, '.codex'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  vi.stubEnv('CODEX_HOME', undefined)
  vi.stubEnv('ORCA_CODEX_HOME', undefined)
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  root = mkdtempSync(join(tmpdir(), 'orca-codex-instructions-'))
  mkdirSync(join(root, 'system'))
  source = join(root, 'system', 'AGENTS.md')
  copy = join(root, 'managed', 'AGENTS.md')
  backup = `${copy}.orca-backup`
  writeFileSync(source, 'global v1\n')
  sync()
})

afterEach(() => {
  delete fsHooks.homedir
  delete fsHooks.onBeforeSymlink
  delete fsHooks.onBeforeCopyFile
  delete fsHooks.onBeforeRename
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

it('refreshes an untouched copy without a backup', () => {
  writeFileSync(source, 'global v2\n')
  sync()

  expect(readFileSync(copy, 'utf-8')).toBe('global v2\n')
  expect(existsSync(backup)).toBe(false)
})

it('keeps the edits made in a copy when the source replaces or removes it', () => {
  writeFileSync(copy, 'global v1\nmy rule\n')
  sync()

  expect(readFileSync(copy, 'utf-8')).toBe('global v1\n')
  expect(readFileSync(backup, 'utf-8')).toBe('global v1\nmy rule\n')

  writeFileSync(copy, 'my second rule\n')
  rmSync(source)
  sync()

  expect(existsSync(copy)).toBe(false)
  expect(readFileSync(backup, 'utf-8')).toBe('my second rule\n')
})

it('backs up a differing copy whose marker predates content hashes', () => {
  writeFileSync(
    join(root, 'managed', '.orca-resource-copies', 'AGENTS.md.json'),
    JSON.stringify({ sourcePath: source })
  )
  writeFileSync(copy, 'edited before the update\n')
  sync()

  expect(readFileSync(copy, 'utf-8')).toBe('global v1\n')
  expect(readFileSync(backup, 'utf-8')).toBe('edited before the update\n')
})

it('keeps a folder that replaced the copy', () => {
  rmSync(copy)
  mkdirSync(copy)
  writeFileSync(join(copy, 'mine.md'), 'my rules\n')
  sync()
  rmSync(source)
  sync()

  expect(readFileSync(join(copy, 'mine.md'), 'utf-8')).toBe('my rules\n')
})

it('refreshes and removes an untouched AGENTS.override.md copy but keeps an edited one', () => {
  const overrideSource = join(root, 'system', 'AGENTS.override.md')
  const overrideCopy = join(root, 'managed', 'AGENTS.override.md')
  writeFileSync(overrideSource, 'override v1\n')
  sync()
  writeFileSync(overrideSource, 'override v2\n')
  sync()
  expect(readFileSync(overrideCopy, 'utf-8')).toBe('override v2\n')
  rmSync(overrideSource)
  sync()
  expect(existsSync(overrideCopy)).toBe(false)

  writeFileSync(overrideSource, 'override v3\n')
  sync()
  writeFileSync(overrideCopy, 'my override\n')
  sync()
  rmSync(overrideSource)
  sync()
  expect(readFileSync(overrideCopy, 'utf-8')).toBe('my override\n')
  expect(readdirSync(join(root, 'managed')).filter((name) => name.includes('.orca-'))).toEqual([
    '.orca-resource-copies'
  ])
})

it('keeps an AGENTS.override.md that appears while Orca copies or links', () => {
  const overrideCopy = join(root, 'managed', 'AGENTS.override.md')
  writeFileSync(join(root, 'system', 'AGENTS.override.md'), 'global override\n')
  fsHooks.onBeforeCopyFile = (dest) => writeFileSync(dest, 'appeared before copy\n')
  sync()
  expect(readFileSync(overrideCopy, 'utf-8')).toBe('appeared before copy\n')

  rmSync(overrideCopy)
  delete fsHooks.onBeforeCopyFile
  linkDefaultHomeToSystem()
  fsHooks.onBeforeSymlink = (path) => {
    if (path === overrideCopy) {
      writeFileSync(path, 'appeared before link\n')
    }
  }
  syncSystemCodexResourcesIntoManagedHome(join(root, 'managed'))
  expect(readFileSync(overrideCopy, 'utf-8')).toBe('appeared before link\n')
})

it('still owns an AGENTS.override.md copy whose source changed while it was made', () => {
  const overrideSource = join(root, 'system', 'AGENTS.override.md')
  const overrideCopy = join(root, 'managed', 'AGENTS.override.md')
  writeFileSync(overrideSource, 'override v1\n')
  fsHooks.onBeforeCopyFile = () => writeFileSync(overrideSource, 'override v2\n')
  sync()
  expect(readFileSync(overrideCopy, 'utf-8')).toBe('override v1\n')

  delete fsHooks.onBeforeCopyFile
  sync()
  expect(readFileSync(overrideCopy, 'utf-8')).toBe('override v2\n')
})

it('keeps AGENTS.override.md edits saved while Orca refreshes the copy', () => {
  const managed = join(root, 'managed')
  const overrideSource = join(root, 'system', 'AGENTS.override.md')
  const overrideCopy = join(managed, 'AGENTS.override.md')
  const discarded = (): string[] =>
    readdirSync(managed).filter((name) => name.includes('.orca-discarded-'))
  writeFileSync(overrideSource, 'override v1\n')
  sync()
  writeFileSync(overrideSource, 'override v2\n')
  fsHooks.onBeforeRename = (from) => {
    if (from === overrideCopy) {
      writeFileSync(from, 'first edit\n')
    }
  }
  sync()
  expect(readFileSync(overrideCopy, 'utf-8')).toBe('first edit\n')
  expect(discarded()).toEqual([])

  rmSync(overrideCopy)
  delete fsHooks.onBeforeRename
  sync()
  writeFileSync(overrideSource, 'override v3\n')
  fsHooks.onBeforeRename = (from) => {
    if (from === overrideCopy) {
      writeFileSync(from, 'first edit\n')
    }
  }
  fsHooks.onBeforeCopyFile = (dest) => writeFileSync(dest, 'second edit\n')
  sync()
  expect(readFileSync(overrideCopy, 'utf-8')).toBe('second edit\n')
  expect(discarded().map((name) => readFileSync(join(managed, name), 'utf-8'))).toEqual([
    'first edit\n'
  ])
})

it.skipIf(process.platform === 'win32')(
  'does not freeze the AGENTS.override.md link another launch made in place of a copy',
  () => {
    const overrideSource = join(root, 'system', 'AGENTS.override.md')
    const overrideCopy = join(root, 'managed', 'AGENTS.override.md')
    writeFileSync(overrideSource, 'override v1\n')
    sync()
    writeFileSync(overrideSource, 'override v2\n')
    linkDefaultHomeToSystem()
    fsHooks.onBeforeRename = (from) => {
      if (from === overrideCopy) {
        delete fsHooks.onBeforeRename
        syncSystemCodexResourcesIntoManagedHome(join(root, 'managed'))
      }
    }
    syncSystemCodexResourcesIntoManagedHome(join(root, 'managed'))

    writeFileSync(overrideSource, 'override v3\n')
    expect(readFileSync(overrideCopy, 'utf-8')).toBe('override v3\n')
  }
)
