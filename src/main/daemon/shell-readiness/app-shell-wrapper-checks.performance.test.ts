import type * as Fs from 'node:fs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { writeShellWrapperFiles } from '../../pty/shell-startup/shell-wrapper-file-writer'
import {
  buildDaemonShellReadyWrapperFiles,
  getShellWrapperContractPath
} from './daemon-shell-ready-wrapper-fileset'
import { getShellLaunchConfig } from './shell-ready'

// Guards #52880: wrapper-tree checks run on the daemon's event loop for every terminal spawn.
const calls = vi.hoisted(() => ({ fs: 0, contractBytes: 0 }))

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof Fs>()
  const counted =
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    (...args: A): R => {
      calls.fs += 1
      return fn(...args)
    }
  return {
    ...fs,
    realpathSync: counted(fs.realpathSync),
    lstatSync: counted(fs.lstatSync),
    statSync: counted(fs.statSync),
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      calls.fs += 1
      const value = fs.readFileSync(...args)
      calls.contractBytes += String(args[0]).endsWith('contract') ? value.length : 0
      return value
    }
  }
})

let userData: string
let appTree: string
const previous = process.env.ORCA_USER_DATA_PATH

beforeAll(() => {
  userData = mkdtempSync(join(tmpdir(), 'orca-wrapper-checks-'))
  process.env.ORCA_USER_DATA_PATH = userData
  appTree = join(userData, 'shell-wrappers', 'newer-build', 'shell-ready')
  writeShellWrapperFiles(buildDaemonShellReadyWrapperFiles(appTree), '[test]')
  // The daemon's own tree exists, as it does after its first spawn.
  getShellLaunchConfig('/bin/zsh', ['ready'], { inheritedXdgDataDirs: undefined })
})

afterAll(() => {
  if (previous === undefined) {
    delete process.env.ORCA_USER_DATA_PATH
  } else {
    process.env.ORCA_USER_DATA_PATH = previous
  }
  rmSync(userData, { recursive: true, force: true })
})

beforeEach(() => {
  calls.fs = 0
  calls.contractBytes = 0
})

it.skipIf(process.platform === 'win32')('a no-config fish spawn checks no wrapper tree', () => {
  for (const spawns of [10, 100]) {
    calls.fs = 0
    for (let index = 0; index < spawns; index += 1) {
      getShellLaunchConfig('/usr/bin/fish', [], {
        inheritedXdgDataDirs: undefined,
        shellArgs: ['--no-config'],
        appWrapperRoot: appTree
      })
    }
    expect(calls.fs).toBe(0)
  }
})

it.skipIf(process.platform === 'win32')('an oversized contract is rejected unread', () => {
  writeFileSync(getShellWrapperContractPath(appTree), '9'.repeat(64 * 1024))
  for (let index = 0; index < 100; index += 1) {
    getShellLaunchConfig('/bin/zsh', ['ready'], {
      inheritedXdgDataDirs: undefined,
      appWrapperRoot: appTree
    })
  }
  expect(calls.contractBytes).toBe(0)
})
