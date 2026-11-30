import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { writeShellWrapperFiles } from '../../pty/shell-startup/shell-wrapper-file-writer'
import {
  buildDaemonShellReadyWrapperFiles,
  getShellWrapperContractPath
} from './daemon-shell-ready-wrapper-fileset'
import { getShellLaunchConfig, getShellReadyWrapperRoot } from './shell-ready'

let userData: string
let outside: string
const previous = process.env.ORCA_USER_DATA_PATH

beforeAll(() => {
  userData = mkdtempSync(join(tmpdir(), 'orca-app-wrappers-'))
  outside = mkdtempSync(join(tmpdir(), 'orca-foreign-wrappers-'))
  process.env.ORCA_USER_DATA_PATH = userData
})

afterAll(() => {
  if (previous === undefined) {
    delete process.env.ORCA_USER_DATA_PATH
  } else {
    process.env.ORCA_USER_DATA_PATH = previous
  }
  rmSync(userData, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

function writeTree(root: string): string {
  expect(writeShellWrapperFiles(buildDaemonShellReadyWrapperFiles(root), '[test]')).toBe(true)
  return root
}

function zdotdirFor(appWrapperRoot: string): string | undefined {
  return getShellLaunchConfig('/bin/zsh', ['ready'], {
    inheritedXdgDataDirs: undefined,
    appWrapperRoot
  }).env.ZDOTDIR
}

// A client-named tree drives what every new shell sources, so only a complete one in this
// profile's wrapper dir may replace the daemon's own.
it.skipIf(process.platform === 'win32')('uses only a complete app tree inside the profile', () => {
  const own = join(getShellReadyWrapperRoot(), 'zsh')
  const app = writeTree(join(userData, 'shell-wrappers', 'newer-build', 'shell-ready'))
  const foreign = writeTree(join(outside, 'shell-ready'))
  const escaping = join(userData, 'shell-wrappers', '..', '..', 'escape', 'shell-ready')
  const incomplete = join(userData, 'shell-wrappers', 'missing-build', 'shell-ready')
  const otherContract = writeTree(join(userData, 'shell-wrappers', 'other-contract', 'shell-ready'))
  writeFileSync(getShellWrapperContractPath(otherContract), '0')

  expect(zdotdirFor(app)).toBe(join(app, 'zsh'))
  expect(zdotdirFor(foreign)).toBe(own)
  expect(zdotdirFor(escaping)).toBe(own)
  expect(zdotdirFor(incomplete)).toBe(own)
  expect(zdotdirFor('relative/shell-ready')).toBe(own)
  expect(zdotdirFor(otherContract)).toBe(own)

  const fishInit = (appWrapperRoot: string) =>
    getShellLaunchConfig('/usr/bin/fish', ['ready'], {
      hasStartupCommand: true,
      inheritedXdgDataDirs: undefined,
      appWrapperRoot
    }).args?.[2]
  expect(fishInit(app)).toContain(join(app, 'fish'))
  expect(fishInit(foreign)).not.toContain(outside)
})
