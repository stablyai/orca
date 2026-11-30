import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { writeShellWrapperFiles } from '../../pty/shell-startup/shell-wrapper-file-writer'
import { FISH_XDG_DATA_DIRS_PREFIX_ENV } from '../../pty/shell-startup/fish-xdg-data-dirs-handoff'
import { POSIX_SHELL_STARTUP_COMMAND_ENV } from '../../pty/shell-startup/posix-shell-startup-command'
import {
  SHELL_STARTUP_FEATURE_ENV,
  SHELL_STARTUP_FEATURES
} from '../../pty/shell-startup/shell-startup-features'
import { inheritedZdotdirEnv } from '../../pty/shell-startup/zsh-wrapper-dir-ownership'
import {
  buildDaemonShellReadyWrapperFiles,
  getShellWrapperContractPath,
  SHELL_WRAPPER_CONTRACT
} from './daemon-shell-ready-wrapper-fileset'
import { SHELL_READY_MARKER } from './daemon-shell-ready-marker'
import { validateAppShellWrapperRoot } from './app-shell-wrapper-tree'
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

async function zdotdirFor(appRoot: string): Promise<string | undefined> {
  return getShellLaunchConfig('/bin/zsh', ['ready'], {
    inheritedXdgDataDirs: undefined,
    appWrapperRoot: (await validateAppShellWrapperRoot(appRoot)) ?? undefined
  }).env.ZDOTDIR
}

// A client-named tree drives what every new shell sources, so only a complete one in this
// profile's wrapper dir may replace the daemon's own.
it.skipIf(process.platform === 'win32')(
  'uses only a complete app tree inside the profile',
  async () => {
    const own = join(getShellReadyWrapperRoot(), 'zsh')
    const app = writeTree(join(userData, 'shell-wrappers', 'newer-build', 'shell-ready'))
    const foreign = writeTree(join(outside, 'shell-ready'))
    const escaping = join(userData, 'shell-wrappers', '..', '..', 'escape', 'shell-ready')
    const incomplete = join(userData, 'shell-wrappers', 'missing-build', 'shell-ready')
    const otherContract = writeTree(
      join(userData, 'shell-wrappers', 'other-contract', 'shell-ready')
    )
    writeFileSync(getShellWrapperContractPath(otherContract), '0')
    const linked = join(userData, 'shell-wrappers', 'linked')
    mkdirSync(linked, { recursive: true })
    symlinkSync(foreign, join(linked, 'shell-ready'))

    expect(await zdotdirFor(app)).toBe(join(realpathSync(app), 'zsh'))
    expect(await zdotdirFor(foreign)).toBe(own)
    expect(await zdotdirFor(escaping)).toBe(own)
    expect(await zdotdirFor(incomplete)).toBe(own)
    expect(await zdotdirFor('relative/shell-ready')).toBe(own)
    expect(await zdotdirFor(otherContract)).toBe(own)
    expect(await zdotdirFor(join(linked, 'shell-ready'))).toBe(own)

    // Moving a validated tree outside the profile and symlinking it back must invalidate the cache.
    const moved = writeTree(join(userData, 'shell-wrappers', 'moved-build', 'shell-ready'))
    expect(await zdotdirFor(moved)).toBe(join(realpathSync(moved), 'zsh'))
    const relocated = join(outside, 'relocated-shell-ready')
    renameSync(moved, relocated)
    symlinkSync(relocated, moved)
    expect(await zdotdirFor(moved)).toBe(own)

    const fishInit = async (appRoot: string) =>
      getShellLaunchConfig('/usr/bin/fish', ['ready'], {
        hasStartupCommand: true,
        inheritedXdgDataDirs: undefined,
        appWrapperRoot: (await validateAppShellWrapperRoot(appRoot)) ?? undefined
      }).args?.[2]
    expect(await fishInit(app)).toContain(join(realpathSync(app), 'fish'))
    expect(await fishInit(foreign)).not.toContain(outside)
    // fish collapses `\\` and `\'` even in single quotes, so both are escaped.
    const odd = writeTree(join(userData, 'shell-wrappers', "a\\\\b'c", 'shell-ready'))
    expect(await fishInit(odd)).toMatch(
      /^builtin source '.*\/a\\\\\\\\b\\'c\/shell-ready\/fish\/orca-startup-ready\.fish'$/
    )
  }
)

// Kept daemons run newer apps' wrappers while these match; changing one needs a contract bump.
it('pins what wrappers and the daemon agree on to the contract version', () => {
  expect({
    contract: SHELL_WRAPPER_CONTRACT,
    marker: SHELL_READY_MARKER,
    featuresEnv: SHELL_STARTUP_FEATURE_ENV,
    features: SHELL_STARTUP_FEATURES,
    startupCommandEnv: POSIX_SHELL_STARTUP_COMMAND_ENV,
    fishPrefixEnv: FISH_XDG_DATA_DIRS_PREFIX_ENV,
    zdotdirEnv: Object.keys(inheritedZdotdirEnv('/home'))
  }).toEqual({
    contract: '1',
    marker: '\\033]777;orca-shell-ready\\007',
    featuresEnv: 'ORCA_SHELL_FEATURES',
    features: ['overlay', 'history', 'markers', 'ready', 'identity', 'startup'],
    startupCommandEnv: 'ORCA_POSIX_SHELL_STARTUP_COMMAND',
    fishPrefixEnv: 'ORCA_FISH_XDG_DATA_DIRS_PREFIX',
    zdotdirEnv: ['ORCA_ORIG_ZDOTDIR']
  })
})
