import type * as Fs from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { writeShellWrapperFiles } from '../../pty/shell-startup/shell-wrapper-file-writer'
import {
  buildDaemonShellReadyWrapperFiles,
  getShellWrapperContractPath
} from './daemon-shell-ready-wrapper-fileset'
import {
  mayUseAppShellWrapperTree,
  validateAppShellWrapperRoot
} from './app-shell-wrapper-tree'
import { getShellLaunchConfig } from './shell-ready'

// Guards #52880: the daemon checks the app's wrapper tree in createOrAttach for every terminal.
const calls = vi.hoisted(() => ({ syncFs: 0, contractReads: 0, contractBytes: 0 }))

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof Fs>()
  const counted =
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    (...args: A): R => {
      calls.syncFs += 1
      return fn(...args)
    }
  return {
    ...fs,
    statSync: counted(fs.statSync),
    lstatSync: counted(fs.lstatSync),
    realpathSync: counted(fs.realpathSync),
    readFileSync: counted(fs.readFileSync)
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    readFile: async (...args: Parameters<typeof fs.readFile>) => {
      const value = await fs.readFile(...args)
      if (String(args[0]).endsWith('contract')) {
        calls.contractReads += 1
        calls.contractBytes += value.length
      }
      return value
    }
  }
})

let userData: string
const previous = process.env.ORCA_USER_DATA_PATH

function writeTree(name: string): string {
  const root = join(userData, 'shell-wrappers', name, 'shell-ready')
  writeShellWrapperFiles(buildDaemonShellReadyWrapperFiles(root), '[test]')
  return root
}

beforeAll(() => {
  userData = mkdtempSync(join(tmpdir(), 'orca-wrapper-checks-'))
  process.env.ORCA_USER_DATA_PATH = userData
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
  calls.syncFs = 0
  calls.contractReads = 0
  calls.contractBytes = 0
})

it.skipIf(process.platform === 'win32')(
  'an unchanged tree is checked once, not per spawn',
  async () => {
    const root = writeTree('stable')
    for (const spawns of [10, 100]) {
      for (let index = 0; index < spawns; index += 1) {
        expect(await validateAppShellWrapperRoot(root)).not.toBeNull()
      }
    }
    expect(calls.contractReads).toBe(1)
  }
)

it.skipIf(process.platform === 'win32')('an oversized contract is rejected unread', async () => {
  const root = writeTree('oversized')
  writeFileSync(getShellWrapperContractPath(root), '9'.repeat(64 * 1024))
  for (let index = 0; index < 100; index += 1) {
    expect(await validateAppShellWrapperRoot(root)).toBeNull()
  }
  expect(calls.contractBytes).toBe(0)
})

it.skipIf(process.platform === 'win32')(
  'building a launch for a spawn does no wrapper checks',
  () => {
    const root = writeTree('launch')
    calls.syncFs = 0
    for (let index = 0; index < 100; index += 1) {
      getShellLaunchConfig('/bin/zsh', ['ready'], {
        inheritedXdgDataDirs: undefined,
        appWrapperRoot: root
      })
      getShellLaunchConfig('/usr/bin/fish', [], {
        inheritedXdgDataDirs: undefined,
        shellArgs: ['--no-config']
      })
    }
    expect(calls.syncFs).toBe(0)
  }
)

it.skipIf(process.platform === 'win32')(
  'concurrent cold validations for one root coalesce to one contract read',
  async () => {
    const root = writeTree('concurrent-cold')
    const results = await Promise.all(
      Array.from({ length: 100 }, () => validateAppShellWrapperRoot(root))
    )
    expect(results.every((value) => value !== null)).toBe(true)
    expect(calls.contractReads).toBe(1)
  }
)

it.skipIf(process.platform === 'win32')(
  'ineligible launches skip wrapper tree eligibility without wrapper fs work',
  async () => {
    const envToDelete = [
      'ORCA_HISTFILE',
      'ORCA_DATA_ACCOUNT_DATA_HOME',
      'ORCA_OPENCODE_CONFIG_DIR',
      'ORCA_MIMOCODE_CONFIG_DIR',
      'ORCA_OMP_STATUS_EXTENSION',
      'ORCA_CODEX_HOME',
      'ORCA_AGENT_TEAMS_SHIM_DIR',
      'ORCA_REMOTE_CLI_BIN_DIR',
      'ORCA_REMOTE_VIEWER_CLIPBOARD'
    ]
    expect(
      await mayUseAppShellWrapperTree({
        shellOverride: '/usr/bin/fish',
        terminalShellArgs: ['--no-config'],
        envToDelete
      })
    ).toBe(false)
    expect(
      await mayUseAppShellWrapperTree({
        shellOverride: '/bin/zsh',
        envToDelete
      })
    ).toBe(false)
    expect(
      await mayUseAppShellWrapperTree({
        shellOverride: '/bin/sh',
        envToDelete
      })
    ).toBe(false)
    expect(calls.contractReads).toBe(0)
    expect(calls.syncFs).toBe(0)
  }
)
