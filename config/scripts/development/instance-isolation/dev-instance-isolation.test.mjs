import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  dropInheritedDevInstanceEnv,
  resolveDevCliUserDataPath,
  resolveDevProfile,
  sameFilesystemPath
} from './dev-instance-isolation.mjs'

const projectDir = path.resolve(import.meta.dirname, '../../../..')
const nodeExecutable = process.env.ORCA_TEST_NODE_EXECUTABLE ?? process.execPath
const launcherFiles = [
  'config/scripts/development/launch/orca-dev.mjs',
  'config/scripts/development/launch/dev-cli-terminal-wrapper.mjs',
  'config/scripts/development/instance-isolation/dev-instance-isolation.mjs'
]

function expectedSharedProfile(homeEnv, platform = process.platform) {
  if (platform === 'darwin') {
    return path.join(homeEnv.HOME, 'Library', 'Application Support', 'orca-dev')
  }
  if (platform === 'win32') {
    return path.join(homeEnv.APPDATA, 'orca-dev')
  }
  return path.join(homeEnv.XDG_CONFIG_HOME, 'orca-dev')
}

function createFakeCheckout(root, name, { linkedWorktree = false } = {}) {
  const dir = path.join(root, name)
  for (const file of launcherFiles) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    copyFileSync(path.join(projectDir, file), path.join(dir, file))
  }
  if (linkedWorktree) {
    writeFileSync(path.join(dir, '.git'), 'gitdir: ../main/.git/worktrees/linked\n')
  }
  return {
    dir: realpathSync.native(dir),
    launcher: path.join(dir, 'config/scripts/development/launch/orca-dev.mjs')
  }
}

function baseProcessEnv(homeRoot) {
  const appData = path.join(homeRoot, 'AppData', 'Roaming')
  const xdgConfig = path.join(homeRoot, '.config')
  return {
    ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    ...(process.env.COMSPEC ? { COMSPEC: process.env.COMSPEC } : {}),
    ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
    ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
    HOME: homeRoot,
    USERPROFILE: homeRoot,
    APPDATA: appData,
    XDG_CONFIG_HOME: xdgConfig
  }
}

describe('dev-instance-isolation path equality and profile precedence', { timeout: 60_000 }, () => {
  let root
  let homeRoot
  let homeEnv
  let checkoutA
  let checkoutB
  let symlinkToA
  let stubCli
  let stubMarker
  let stubViteCli

  beforeAll(() => {
    root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'orca-dev-profile-precedence-')))
    homeRoot = path.join(root, 'home')
    mkdirSync(homeRoot, { recursive: true })
    homeEnv = baseProcessEnv(homeRoot)
    checkoutA = createFakeCheckout(root, 'checkout-a', { linkedWorktree: true })
    checkoutB = createFakeCheckout(root, 'checkout-b', { linkedWorktree: true })
    symlinkToA = path.join(root, 'checkout-a-link')
    symlinkSync(checkoutA.dir, symlinkToA, process.platform === 'win32' ? 'junction' : 'dir')

    stubMarker = path.join(root, 'stub-cli-ran')
    stubCli = path.join(root, 'stub-cli.mjs')
    writeFileSync(
      stubCli,
      [
        "import { writeFileSync } from 'node:fs'",
        'if (process.env.TEST_MARKER) writeFileSync(process.env.TEST_MARKER, "ran")',
        'process.stdout.write(JSON.stringify({',
        '  userData: process.env.ORCA_USER_DATA_PATH,',
        '  repoRoot: process.env.ORCA_DEV_REPO_ROOT',
        '}))'
      ].join('\n')
    )

    stubViteCli = path.join(root, 'stub-vite.mjs')
    writeFileSync(
      stubViteCli,
      [
        'process.stdout.write(JSON.stringify({',
        '  userData: process.env.ORCA_DEV_USER_DATA_PATH,',
        '  repoRoot: process.env.ORCA_DEV_REPO_ROOT,',
        '  devProfile: process.env.ORCA_DEV_PROFILE ?? null',
        '}))'
      ].join('\n')
    )
  })

  afterAll(() => {
    if (root) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('compares symlinks, platform win32 paths on POSIX, and case-insensitive paths canonically', () => {
    expect(sameFilesystemPath(symlinkToA, checkoutA.dir)).toBe(true)
    expect(sameFilesystemPath('C:\\Repo', 'c:\\repo\\', 'win32')).toBe(true)
    expect(sameFilesystemPath('C:/Repo/', 'c:\\repo', 'win32')).toBe(true)

    const caseDir = path.join(root, 'CaseDir')
    const lowerCaseDir = path.join(root, 'casedir')
    mkdirSync(caseDir, { recursive: true })
    if (existsSync(lowerCaseDir)) {
      expect(sameFilesystemPath(caseDir, lowerCaseDir)).toBe(true)
    }
  })

  it('keeps the session profile for a symlinked same checkout and drops trailing-slash inherited paths for another checkout', () => {
    const sessionProfile = path.join(root, 'session-profile-p')
    mkdirSync(sessionProfile, { recursive: true })

    const sameCheckoutEnv = {
      ...homeEnv,
      ORCA_DEV_REPO_ROOT: symlinkToA,
      ORCA_USER_DATA_PATH: sessionProfile,
      ORCA_DEV_USER_DATA_PATH: sessionProfile
    }
    expect(resolveDevCliUserDataPath({ repoRoot: checkoutA.dir, env: sameCheckoutEnv })).toBe(
      sessionProfile
    )

    const otherCheckoutEnv = {
      ...homeEnv,
      ORCA_DEV_REPO_ROOT: checkoutA.dir,
      ORCA_USER_DATA_PATH: sessionProfile,
      ORCA_DEV_USER_DATA_PATH: `${sessionProfile}${path.sep}`
    }
    const resolvedB = resolveDevCliUserDataPath({
      repoRoot: checkoutB.dir,
      env: otherCheckoutEnv
    })
    expect(otherCheckoutEnv.ORCA_DEV_USER_DATA_PATH).toBeUndefined()
    expect(otherCheckoutEnv.ORCA_DEV_REPO_ROOT).toBeUndefined()
    expect(resolvedB).not.toBe(sessionProfile)
    expect(path.dirname(resolvedB)).toBe(
      path.join(path.dirname(expectedSharedProfile(homeEnv)), 'orca-dev-wt')
    )
  })

  it('honors mode: shared inside a same-checkout session, validates invalid ORCA_DEV_PROFILE with an explicit path, and preserves explicit matching paths outside a session', () => {
    const wtProfile = path.join(root, 'wt-profile')
    const sameCheckoutEnv = {
      ...homeEnv,
      ORCA_DEV_REPO_ROOT: checkoutA.dir,
      ORCA_DEV_BRANCH: 'feat/test',
      ORCA_USER_DATA_PATH: wtProfile,
      ORCA_DEV_USER_DATA_PATH: wtProfile
    }
    dropInheritedDevInstanceEnv(sameCheckoutEnv, checkoutA.dir, { mode: 'shared' })
    expect(sameCheckoutEnv.ORCA_DEV_USER_DATA_PATH).toBeUndefined()
    expect(sameCheckoutEnv.ORCA_DEV_BRANCH).toBe('feat/test')
    expect(
      resolveDevProfile({ repoRoot: checkoutA.dir, mode: 'shared', env: sameCheckoutEnv })
    ).toEqual({
      kind: 'shared',
      userDataPath: expectedSharedProfile(homeEnv)
    })

    expect(() =>
      resolveDevProfile({
        repoRoot: checkoutA.dir,
        env: {
          ...homeEnv,
          ORCA_DEV_USER_DATA_PATH: path.join(root, 'explicit-profile'),
          ORCA_DEV_PROFILE: 'bogus'
        }
      })
    ).toThrow(/ORCA_DEV_PROFILE must be one of/)

    const explicitBoth = path.join(root, 'explicit-outside-session')
    const outsideSessionEnv = {
      ...homeEnv,
      ORCA_USER_DATA_PATH: explicitBoth,
      ORCA_DEV_USER_DATA_PATH: explicitBoth,
      ORCA_DEV_PROFILE: 'shared'
    }
    dropInheritedDevInstanceEnv(outsideSessionEnv, checkoutA.dir)
    expect(resolveDevProfile({ repoRoot: checkoutA.dir, env: outsideSessionEnv })).toEqual({
      kind: 'custom',
      userDataPath: explicitBoth
    })
  })

  it('honors ORCA_DEV_PROFILE, rejects invalid values before spawning, and exports canonical ORCA_DEV_REPO_ROOT across checkouts in orca-dev', () => {
    const wtProfile = path.join(root, 'session-wt-profile')
    mkdirSync(wtProfile, { recursive: true })

    const sharedRun = spawnSync(nodeExecutable, [checkoutA.launcher, 'status'], {
      env: {
        ...homeEnv,
        ORCA_DEV_CLI_ENTRY_PATH: stubCli,
        ORCA_DEV_REPO_ROOT: checkoutA.dir,
        ORCA_USER_DATA_PATH: wtProfile,
        ORCA_DEV_USER_DATA_PATH: wtProfile,
        ORCA_DEV_PROFILE: 'shared',
        ORCA_APP_EXECUTABLE: path.join(root, 'Electron')
      },
      encoding: 'utf8'
    })
    expect(sharedRun.status).toBe(0)
    expect(JSON.parse(sharedRun.stdout)).toEqual({
      userData: expectedSharedProfile(homeEnv),
      repoRoot: checkoutA.dir
    })

    rmSync(stubMarker, { force: true })
    const bogusRun = spawnSync(nodeExecutable, [checkoutA.launcher, 'status'], {
      env: {
        ...homeEnv,
        ORCA_DEV_CLI_ENTRY_PATH: stubCli,
        TEST_MARKER: stubMarker,
        ORCA_DEV_REPO_ROOT: checkoutA.dir,
        ORCA_USER_DATA_PATH: wtProfile,
        ORCA_DEV_USER_DATA_PATH: wtProfile,
        ORCA_DEV_PROFILE: 'bogus',
        ORCA_APP_EXECUTABLE: path.join(root, 'Electron')
      },
      encoding: 'utf8'
    })
    expect(bogusRun.status).not.toBe(0)
    expect(existsSync(stubMarker)).toBe(false)

    // Launch A's orca-dev to get the ORCA_DEV_REPO_ROOT a serve runtime exports to its sessions.
    const serveProfile = path.join(root, 'serve-profile-a')
    mkdirSync(serveProfile, { recursive: true })
    const serveLaunch = spawnSync(nodeExecutable, [checkoutA.launcher, 'serve'], {
      env: {
        ...homeEnv,
        ORCA_DEV_CLI_ENTRY_PATH: stubCli,
        ORCA_DEV_USER_DATA_PATH: serveProfile,
        ORCA_APP_EXECUTABLE: path.join(root, 'Electron')
      },
      encoding: 'utf8'
    })
    expect(serveLaunch.status).toBe(0)
    const exportedFromA = JSON.parse(serveLaunch.stdout)
    expect(exportedFromA).toEqual({
      userData: serveProfile,
      repoRoot: checkoutA.dir
    })

    const serveSessionEnv = {
      ...homeEnv,
      ORCA_DEV_CLI_ENTRY_PATH: stubCli,
      ORCA_DEV_REPO_ROOT: exportedFromA.repoRoot,
      ORCA_USER_DATA_PATH: serveProfile,
      ORCA_DEV_USER_DATA_PATH: serveProfile,
      ORCA_APP_EXECUTABLE: path.join(root, 'Electron')
    }

    const sameCheckoutRun = spawnSync(nodeExecutable, [checkoutA.launcher, 'status'], {
      env: serveSessionEnv,
      encoding: 'utf8'
    })
    expect(sameCheckoutRun.status).toBe(0)
    expect(JSON.parse(sameCheckoutRun.stdout)).toEqual({
      userData: serveProfile,
      repoRoot: checkoutA.dir
    })

    const otherCheckoutRun = spawnSync(nodeExecutable, [checkoutB.launcher, 'status'], {
      env: serveSessionEnv,
      encoding: 'utf8'
    })
    expect(otherCheckoutRun.status).toBe(0)
    const otherCheckoutOutput = JSON.parse(otherCheckoutRun.stdout)
    expect(otherCheckoutOutput.userData).not.toBe(serveProfile)
    expect(otherCheckoutOutput.userData).toContain(`${path.sep}orca-dev-wt${path.sep}`)
    expect(otherCheckoutOutput.repoRoot).toBe(checkoutB.dir)
  })

  it('passes --shared-profile through in run-electron-vite-dev, preserves explicit matching paths outside sessions, and canonicalizes ORCA_DEV_REPO_ROOT', () => {
    const runnerPath = path.join(
      projectDir,
      'config/scripts/development/launch/run-electron-vite-dev.mjs'
    )
    const canonicalProjectDir = realpathSync.native(projectDir)
    const projectSymlink = path.join(root, 'project-link')
    symlinkSync(
      canonicalProjectDir,
      projectSymlink,
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    const runnerBaseEnv = {
      ...homeEnv,
      ORCA_ELECTRON_VITE_CLI: stubViteCli,
      ORCA_VITE_CLI: stubViteCli,
      ORCA_SKIP_DEV_CLI_PREPARE: '1',
      ORCA_SKIP_DEV_ELECTRON_APP_PREPARE: '1',
      ORCA_SKIP_DEV_WEB_PREPARE: '1'
    }

    const wtProfile = path.join(root, 'runner-wt-profile')
    const sharedRunner = spawnSync(nodeExecutable, [runnerPath, '--shared-profile', '--help'], {
      env: {
        ...runnerBaseEnv,
        ORCA_DEV_REPO_ROOT: canonicalProjectDir,
        ORCA_USER_DATA_PATH: wtProfile,
        ORCA_DEV_USER_DATA_PATH: wtProfile
      },
      encoding: 'utf8'
    })
    expect(sharedRunner.status).toBe(0)
    expect(JSON.parse(sharedRunner.stdout)).toEqual({
      userData: expectedSharedProfile(homeEnv),
      repoRoot: canonicalProjectDir,
      devProfile: null
    })

    const flagOverridesEnvRunner = spawnSync(
      nodeExecutable,
      [runnerPath, '--worktree-profile', '--help'],
      {
        env: {
          ...runnerBaseEnv,
          ORCA_DEV_PROFILE: 'shared'
        },
        encoding: 'utf8'
      }
    )
    expect(flagOverridesEnvRunner.status).toBe(0)
    const flagOverridesOutput = JSON.parse(flagOverridesEnvRunner.stdout)
    expect(path.dirname(flagOverridesOutput.userData)).toBe(
      path.join(path.dirname(expectedSharedProfile(homeEnv)), 'orca-dev-wt')
    )
    expect(flagOverridesOutput.devProfile).toBeNull()

    const symlinkSameCheckoutRunner = spawnSync(nodeExecutable, [runnerPath, '--help'], {
      env: {
        ...runnerBaseEnv,
        ORCA_DEV_REPO_ROOT: projectSymlink,
        ORCA_USER_DATA_PATH: wtProfile,
        ORCA_DEV_USER_DATA_PATH: wtProfile
      },
      encoding: 'utf8'
    })
    expect(symlinkSameCheckoutRunner.status).toBe(0)
    expect(JSON.parse(symlinkSameCheckoutRunner.stdout)).toEqual({
      userData: wtProfile,
      repoRoot: canonicalProjectDir,
      devProfile: null
    })

    const explicitProfile = path.join(root, 'runner-explicit-profile')
    const explicitRunner = spawnSync(nodeExecutable, [runnerPath, '--help'], {
      env: {
        ...runnerBaseEnv,
        ORCA_USER_DATA_PATH: explicitProfile,
        ORCA_DEV_USER_DATA_PATH: explicitProfile
      },
      encoding: 'utf8'
    })
    expect(explicitRunner.status).toBe(0)
    expect(JSON.parse(explicitRunner.stdout)).toEqual({
      userData: explicitProfile,
      repoRoot: canonicalProjectDir,
      devProfile: null
    })
  })
})
