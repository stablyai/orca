import type * as NodeFs from 'node:fs'
import type * as NodeOs from 'node:os'
import {
  constants,
  existsSync,
  lstatSync,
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
    onBeforeCopyFile?: (dest: string, mode?: number) => void
    onBeforeCp?: (dest: string) => void
    onBeforeRename?: (from: string, to: string) => void
    failMarkerWrite?: boolean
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
      fsHooks.onBeforeCopyFile?.(String(dest), mode)
      return actual.copyFileSync(src, dest, mode)
    },
    cpSync: (
      src: Parameters<typeof actual.cpSync>[0],
      dest: Parameters<typeof actual.cpSync>[1],
      opts?: Parameters<typeof actual.cpSync>[2]
    ) => {
      fsHooks.onBeforeCp?.(String(dest))
      return actual.cpSync(src, dest, opts)
    },
    renameSync: (
      oldPath: Parameters<typeof actual.renameSync>[0],
      newPath: Parameters<typeof actual.renameSync>[1]
    ) => {
      fsHooks.onBeforeRename?.(String(oldPath), String(newPath))
      return actual.renameSync(oldPath, newPath)
    },
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (fsHooks.failMarkerWrite && String(args[0]).includes('.orca-resource-copies')) {
        throw Object.assign(new Error('simulated marker write failure'), { code: 'ENOSPC' })
      }
      return actual.writeFileSync(...args)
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
  delete fsHooks.onBeforeCp
  delete fsHooks.onBeforeRename
  fsHooks.failMarkerWrite = false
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

it('copies and refreshes AGENTS.override.md in copy-only mode while preserving account edits and dereferencing symlink sources', () => {
  const overrideSource = join(root, 'system', 'AGENTS.override.md')
  const overrideCopy = join(root, 'managed', 'AGENTS.override.md')
  const overrideBackup = `${overrideCopy}.orca-backup`
  writeFileSync(overrideSource, 'override v1\r\n')
  sync()
  expect(readFileSync(overrideCopy, 'utf-8')).toBe('override v1\r\n')
  expect(readdirSync(join(root, 'managed')).filter((name) => name.includes('.orca-copy'))).toEqual(
    []
  )

  // Untouched Orca-owned copy refreshes cleanly on global update.
  writeFileSync(overrideSource, 'override v2\r\n')
  sync()
  expect(readFileSync(overrideCopy, 'utf-8')).toBe('override v2\r\n')
  expect(existsSync(overrideBackup)).toBe(false)

  // Locally edited copy is preserved untouched (no overwrite, no backup, no deletion).
  writeFileSync(overrideCopy, 'account local override\r\n')
  writeFileSync(overrideSource, 'override v3\r\n')
  sync()
  expect(readFileSync(overrideCopy, 'utf-8')).toBe('account local override\r\n')
  expect(existsSync(overrideBackup)).toBe(false)

  rmSync(overrideSource)
  sync()
  expect(readFileSync(overrideCopy, 'utf-8')).toBe('account local override\r\n')

  // Symlinked global source is materialized as a regular file in copy-only mode.
  if (process.platform !== 'win32') {
    const linkedManaged = join(root, 'managed-from-symlink')
    const realOverride = join(root, 'real-override.md')
    writeFileSync(realOverride, 'from symlink target\r\n')
    symlinkSync(realOverride, overrideSource)
    syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: join(root, 'system'),
      managedHomePath: linkedManaged
    })
    const copied = join(linkedManaged, 'AGENTS.override.md')
    expect(lstatSync(copied).isSymbolicLink()).toBe(false)
    expect(lstatSync(copied).isFile()).toBe(true)
    expect(readFileSync(copied, 'utf-8')).toBe('from symlink target\r\n')
  }
})

it('never replaces or deletes an account AGENTS.override.md file or directory that appears concurrently', () => {
  const systemHome = join(root, 'system')
  writeFileSync(join(systemHome, 'AGENTS.override.md'), 'global override\n')

  // 1. Account file appears right before copy fallback: must use atomic COPYFILE_EXCL and preserve it.
  const copyFileRaceHome = join(root, 'race-copy-file')
  let sawExclusiveCopy = false
  fsHooks.onBeforeCopyFile = (dest, mode) => {
    if (dest.endsWith('AGENTS.override.md')) {
      sawExclusiveCopy = ((mode ?? 0) & constants.COPYFILE_EXCL) !== 0
      writeFileSync(dest, 'concurrent account file\n')
    }
  }
  fsHooks.onBeforeCp = (dest) => {
    if (dest.endsWith('AGENTS.override.md')) {
      writeFileSync(dest, 'concurrent account file\n')
    }
  }
  syncCodexGlobalInstructionsIntoManagedHome({
    systemHomePath: systemHome,
    managedHomePath: copyFileRaceHome
  })
  expect(sawExclusiveCopy).toBe(true)
  expect(readFileSync(join(copyFileRaceHome, 'AGENTS.override.md'), 'utf-8')).toBe(
    'concurrent account file\n'
  )
  expect(readdirSync(copyFileRaceHome).filter((name) => name.includes('.orca-copy'))).toEqual([])
  delete fsHooks.onBeforeCopyFile
  delete fsHooks.onBeforeCp

  // 2. Account directory appears right before copy fallback: directory and contents must survive untouched.
  const copyDirRaceHome = join(root, 'race-copy-dir')
  const createConcurrentDir = (dest: string): void => {
    if (dest.endsWith('AGENTS.override.md')) {
      mkdirSync(dest, { recursive: true })
      writeFileSync(join(dest, 'keep.md'), 'precious account content\n')
    }
  }
  fsHooks.onBeforeCopyFile = (dest) => createConcurrentDir(dest)
  fsHooks.onBeforeCp = (dest) => createConcurrentDir(dest)
  syncCodexGlobalInstructionsIntoManagedHome({
    systemHomePath: systemHome,
    managedHomePath: copyDirRaceHome
  })
  expect(lstatSync(join(copyDirRaceHome, 'AGENTS.override.md')).isDirectory()).toBe(true)
  expect(readFileSync(join(copyDirRaceHome, 'AGENTS.override.md', 'keep.md'), 'utf-8')).toBe(
    'precious account content\n'
  )
  expect(readdirSync(copyDirRaceHome).filter((name) => name.includes('.orca-copy'))).toEqual([])
  delete fsHooks.onBeforeCopyFile
  delete fsHooks.onBeforeCp

  // 3. Account file appears right before symlinkSync (EEXIST): must return without overwriting.
  const symlinkRaceHome = join(root, 'race-symlink-file')
  const fakeHome = join(root, 'fake-home')
  mkdirSync(join(fakeHome, '.codex'), { recursive: true })
  mkdirSync(symlinkRaceHome, { recursive: true })
  writeFileSync(join(fakeHome, '.codex', 'AGENTS.override.md'), 'global override\n')
  fsHooks.homedir = fakeHome
  vi.stubEnv('CODEX_HOME', undefined)
  vi.stubEnv('ORCA_CODEX_HOME', undefined)
  let sawSymlinkAttempt = false
  fsHooks.onBeforeSymlink = (target) => {
    if (target.endsWith('AGENTS.override.md')) {
      sawSymlinkAttempt = true
      writeFileSync(target, 'concurrent symlink race file\n')
    }
  }
  syncSystemCodexResourcesIntoManagedHome(symlinkRaceHome)
  expect(sawSymlinkAttempt).toBe(true)
  expect(readFileSync(join(symlinkRaceHome, 'AGENTS.override.md'), 'utf-8')).toBe(
    'concurrent symlink race file\n'
  )
  delete fsHooks.onBeforeSymlink
  delete fsHooks.homedir

  // 4. Ownership marker is written BEFORE exclusive copy so a crash or failure never leaves an unmarked file
  //    or deletes a concurrent account file.
  const markOrderHome = join(root, 'mark-before-copy')
  const markOrderMarker = join(markOrderHome, '.orca-resource-copies', 'AGENTS.override.md.json')
  let markerExistedBeforeCopy = false
  fsHooks.onBeforeCopyFile = (dest) => {
    if (dest.endsWith('AGENTS.override.md')) {
      markerExistedBeforeCopy = existsSync(markOrderMarker)
      writeFileSync(dest, 'concurrent account file before enospc\n')
      throw Object.assign(new Error('simulated copy failure'), { code: 'ENOSPC' })
    }
  }
  syncCodexGlobalInstructionsIntoManagedHome({
    systemHomePath: systemHome,
    managedHomePath: markOrderHome
  })
  delete fsHooks.onBeforeCopyFile
  expect(markerExistedBeforeCopy).toBe(true)
  expect(readFileSync(join(markOrderHome, 'AGENTS.override.md'), 'utf-8')).toBe(
    'concurrent account file before enospc\n'
  )
  expect(readdirSync(markOrderHome).filter((name) => name.includes('.orca-copy'))).toEqual([])

  // 5. If marker write fails, AGENTS.override.md is never copied at all (no unmarked file or temp snapshot left behind).
  const markerFailHome = join(root, 'marker-fail-no-copy')
  let copyCalledAfterMarkerFail = false
  fsHooks.failMarkerWrite = true
  fsHooks.onBeforeCopyFile = (dest) => {
    if (dest.endsWith('AGENTS.override.md')) {
      copyCalledAfterMarkerFail = true
    }
  }
  syncCodexGlobalInstructionsIntoManagedHome({
    systemHomePath: systemHome,
    managedHomePath: markerFailHome
  })
  fsHooks.failMarkerWrite = false
  delete fsHooks.onBeforeCopyFile
  expect(copyCalledAfterMarkerFail).toBe(false)
  expect(existsSync(join(markerFailHome, 'AGENTS.override.md'))).toBe(false)
  expect(readdirSync(markerFailHome).filter((name) => name.includes('.orca-copy'))).toEqual([])
})

it('publishes the exact AGENTS.override.md snapshot bytes that were hashed into the marker', () => {
  const systemHome = join(root, 'system')
  const overrideSource = join(systemHome, 'AGENTS.override.md')
  const snapshotHome = join(root, 'snapshot-consistency')
  const overrideTarget = join(snapshotHome, 'AGENTS.override.md')
  writeFileSync(overrideSource, 'override v1\r\n')

  // Simulate editing the source between marker hashing and exclusive publication.
  let mutatedSourceBeforePublish = false
  fsHooks.onBeforeCopyFile = (dest) => {
    if (dest.endsWith('AGENTS.override.md')) {
      mutatedSourceBeforePublish = true
      writeFileSync(overrideSource, 'override v2\r\n')
    }
  }
  syncCodexGlobalInstructionsIntoManagedHome({
    systemHomePath: systemHome,
    managedHomePath: snapshotHome
  })
  delete fsHooks.onBeforeCopyFile

  expect(mutatedSourceBeforePublish).toBe(true)
  expect(readFileSync(overrideTarget, 'utf-8')).toBe('override v1\r\n')
  expect(readdirSync(snapshotHome).filter((name) => name.includes('.orca-copy'))).toEqual([])

  // Because target bytes match the marker hash, subsequent updates and removal both apply cleanly.
  writeFileSync(overrideSource, 'override v3\r\n')
  syncCodexGlobalInstructionsIntoManagedHome({
    systemHomePath: systemHome,
    managedHomePath: snapshotHome
  })
  expect(readFileSync(overrideTarget, 'utf-8')).toBe('override v3\r\n')
  expect(readdirSync(snapshotHome).filter((name) => name.includes('.orca-copy'))).toEqual([])

  rmSync(overrideSource)
  syncCodexGlobalInstructionsIntoManagedHome({
    systemHomePath: systemHome,
    managedHomePath: snapshotHome
  })
  expect(existsSync(overrideTarget)).toBe(false)
  expect(readdirSync(snapshotHome).filter((name) => name.includes('.orca-discarded'))).toEqual([])
})

it('preserves an AGENTS.override.md edit saved during refresh or removal without replacing newer files', () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const systemHome = join(root, 'system')
  const overrideSource = join(systemHome, 'AGENTS.override.md')

  // 1. User saves an edit right before refresh renames the copy aside: restore the edit cleanly.
  const refreshHome = join(root, 'refresh-edit-race')
  const refreshTarget = join(refreshHome, 'AGENTS.override.md')
  writeFileSync(overrideSource, 'override v1\r\n')
  syncCodexGlobalInstructionsIntoManagedHome({
    systemHomePath: systemHome,
    managedHomePath: refreshHome
  })
  expect(readFileSync(refreshTarget, 'utf-8')).toBe('override v1\r\n')

  writeFileSync(overrideSource, 'override v2\r\n')
  let injectedRefreshEdit = false
  fsHooks.onBeforeRename = (from, to) => {
    if (from === refreshTarget && to.includes('.orca-discarded-')) {
      injectedRefreshEdit = true
      writeFileSync(refreshTarget, 'user edit saved during refresh\r\n')
    }
  }
  syncCodexGlobalInstructionsIntoManagedHome({
    systemHomePath: systemHome,
    managedHomePath: refreshHome
  })
  delete fsHooks.onBeforeRename

  expect(injectedRefreshEdit).toBe(true)
  expect(readFileSync(refreshTarget, 'utf-8')).toBe('user edit saved during refresh\r\n')
  expect(readdirSync(refreshHome).filter((name) => name.includes('.orca-discarded'))).toEqual([])

  // Subsequent syncs continue preserving the restored edit.
  writeFileSync(overrideSource, 'override v3\r\n')
  syncCodexGlobalInstructionsIntoManagedHome({
    systemHomePath: systemHome,
    managedHomePath: refreshHome
  })
  expect(readFileSync(refreshTarget, 'utf-8')).toBe('user edit saved during refresh\r\n')

  // 2. Concurrent replacement appears before restore: keep the new file AND keep the renamed file + log its path.
  const conflictHome = join(root, 'refresh-restore-conflict')
  const conflictTarget = join(conflictHome, 'AGENTS.override.md')
  writeFileSync(overrideSource, 'override v1\r\n')
  syncCodexGlobalInstructionsIntoManagedHome({
    systemHomePath: systemHome,
    managedHomePath: conflictHome
  })

  rmSync(overrideSource)
  fsHooks.onBeforeRename = (from, to) => {
    if (from === conflictTarget && to.includes('.orca-discarded-')) {
      writeFileSync(conflictTarget, 'user edit 1 before rename\r\n')
    }
  }
  fsHooks.onBeforeCopyFile = (dest) => {
    if (dest === conflictTarget) {
      writeFileSync(conflictTarget, 'user edit 2 before restore\r\n')
    }
  }
  syncCodexGlobalInstructionsIntoManagedHome({
    systemHomePath: systemHome,
    managedHomePath: conflictHome
  })
  delete fsHooks.onBeforeRename
  delete fsHooks.onBeforeCopyFile

  expect(readFileSync(conflictTarget, 'utf-8')).toBe('user edit 2 before restore\r\n')
  const preservedFiles = readdirSync(conflictHome).filter((name) =>
    name.includes('.orca-discarded-')
  )
  expect(preservedFiles).toHaveLength(1)
  const preservedPath = join(conflictHome, preservedFiles[0])
  expect(readFileSync(preservedPath, 'utf-8')).toBe('user edit 1 before rename\r\n')
  expect(
    warnSpy.mock.calls.some((args) => args.some((arg) => String(arg).includes(preservedPath)))
  ).toBe(true)
})
