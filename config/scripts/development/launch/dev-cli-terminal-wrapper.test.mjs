import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  isRuntimeStartingDevCliCommand,
  prepareDevCliTerminalWrappers
} from './dev-cli-terminal-wrapper.mjs'

const projectDir = path.resolve(import.meta.dirname, '../../../..')
const nodeExecutable = process.env.ORCA_TEST_NODE_EXECUTABLE ?? process.execPath
const launcherFiles = [
  'config/scripts/development/launch/orca-dev.mjs',
  'config/scripts/development/launch/dev-cli-terminal-wrapper.mjs',
  'config/scripts/development/instance-isolation/dev-instance-isolation.mjs'
]

function createFakeCheckout(root, name) {
  const dir = path.join(root, name)
  for (const file of launcherFiles) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    copyFileSync(path.join(projectDir, file), path.join(dir, file))
  }
  mkdirSync(path.join(dir, 'out', 'cli'), { recursive: true })
  writeFileSync(
    path.join(dir, 'out', 'cli', 'index.js'),
    'process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), userData: process.env.ORCA_USER_DATA_PATH, appExecutable: process.env.ORCA_APP_EXECUTABLE }))'
  )
  return {
    dir,
    launcher: path.join(dir, 'config/scripts/development/launch/orca-dev.mjs')
  }
}

function baseProcessEnv(homeRoot) {
  return {
    ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    ...(process.env.COMSPEC ? { COMSPEC: process.env.COMSPEC } : {}),
    ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
    ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
    HOME: homeRoot,
    USERPROFILE: homeRoot,
    APPDATA: path.join(homeRoot, 'AppData', 'Roaming'),
    XDG_CONFIG_HOME: path.join(homeRoot, '.config')
  }
}

describe('dev-cli-terminal-wrapper quoting and shim ownership', { timeout: 60_000 }, () => {
  let root
  let homeEnv
  let checkoutA
  let checkoutB

  beforeAll(() => {
    root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'orca-dev-shim-guard-')))
    const homeRoot = path.join(root, 'home')
    mkdirSync(homeRoot, { recursive: true })
    homeEnv = baseProcessEnv(homeRoot)
    checkoutA = createFakeCheckout(root, 'checkout-a')
    checkoutB = createFakeCheckout(root, 'checkout-b')
  })

  afterAll(() => {
    if (root) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('detects runtime-starting commands while skipping global value flags, --help, --reclaim-stale-lock, and serve subcommands', () => {
    expect(isRuntimeStartingDevCliCommand(['serve'])).toBe(true)
    expect(isRuntimeStartingDevCliCommand(['serve', '--json'])).toBe(true)
    expect(isRuntimeStartingDevCliCommand(['open'])).toBe(true)
    expect(isRuntimeStartingDevCliCommand(['--json', 'open'])).toBe(true)
    expect(isRuntimeStartingDevCliCommand(['--environment', 'local', 'serve'])).toBe(true)
    expect(isRuntimeStartingDevCliCommand(['--pairing-code', 'abc123', 'open'])).toBe(true)
    expect(isRuntimeStartingDevCliCommand(['--port', '6768', 'serve'])).toBe(true)
    expect(isRuntimeStartingDevCliCommand(['serve', '--port', '6768'])).toBe(true)
    expect(isRuntimeStartingDevCliCommand(['serve', '--help', '--help=false'])).toBe(true)

    expect(isRuntimeStartingDevCliCommand([])).toBe(false)
    expect(isRuntimeStartingDevCliCommand(['status'])).toBe(false)
    expect(isRuntimeStartingDevCliCommand(['--environment', 'serve', 'status'])).toBe(false)
    expect(isRuntimeStartingDevCliCommand(['--pairing-code', 'open', 'status'])).toBe(false)
    expect(isRuntimeStartingDevCliCommand(['--pairing-code=open', 'status'])).toBe(false)
    expect(isRuntimeStartingDevCliCommand(['serve', '--help'])).toBe(false)
    expect(isRuntimeStartingDevCliCommand(['serve', '-h', '--help=false'])).toBe(false)
    expect(isRuntimeStartingDevCliCommand(['--help', 'serve'])).toBe(false)
    expect(isRuntimeStartingDevCliCommand(['open', '--help'])).toBe(false)
    expect(isRuntimeStartingDevCliCommand(['serve', '--reclaim-stale-lock'])).toBe(false)
    expect(isRuntimeStartingDevCliCommand(['serve', '--reclaim-stale-lock=true'])).toBe(false)
    expect(
      isRuntimeStartingDevCliCommand([
        'serve',
        '--reclaim-stale-lock',
        '--reclaim-stale-lock=false'
      ])
    ).toBe(false)
    expect(isRuntimeStartingDevCliCommand(['serve', 'service', 'status'])).toBe(false)
    expect(isRuntimeStartingDevCliCommand(['serve', '--json', 'service', 'status'])).toBe(false)
    expect(isRuntimeStartingDevCliCommand(['serve', 'reset-identity'])).toBe(false)
    expect(isRuntimeStartingDevCliCommand(['serve', 'restore', 'resume'])).toBe(false)
  })

  it("keeps another checkout's profile shim bytes untouched on non-runtime commands and updates them only for runtime-starting commands", () => {
    const profileP = path.join(root, 'profile-p')
    const shimNames =
      process.platform === 'win32' ? ['orca.cmd', 'orca-dev.cmd'] : ['orca', 'orca-dev']

    prepareDevCliTerminalWrappers({
      repoRoot: checkoutA.dir,
      userDataPath: profileP,
      electronExecutable: path.join(checkoutA.dir, 'Electron')
    })

    const originalShims = Object.fromEntries(
      shimNames.map((name) => [name, readFileSync(path.join(profileP, 'cli', 'bin', name))])
    )

    const nonRuntimeInvocations = [
      ['status'],
      ['--environment', 'serve', 'status'],
      ['--pairing-code', 'open', 'status'],
      ['serve', '--help'],
      ['serve', '--reclaim-stale-lock']
    ]

    for (const args of nonRuntimeInvocations) {
      const run = spawnSync(nodeExecutable, [checkoutB.launcher, ...args], {
        env: {
          ...homeEnv,
          ORCA_DEV_USER_DATA_PATH: profileP,
          ORCA_APP_EXECUTABLE: path.join(checkoutB.dir, 'Electron')
        },
        encoding: 'utf8'
      })
      expect(run.status).toBe(0)
      for (const name of shimNames) {
        expect(
          readFileSync(path.join(profileP, 'cli', 'bin', name)).equals(originalShims[name])
        ).toBe(true)
      }
    }

    const checkoutBLocalShim = readFileSync(
      path.join(checkoutB.dir, 'out', 'bin', shimNames[1]),
      'utf8'
    )
    expect(checkoutBLocalShim).toContain(path.join(checkoutB.dir, 'out', 'cli', 'index.js'))

    const serveRun = spawnSync(
      nodeExecutable,
      [checkoutB.launcher, '--environment', 'local', 'serve'],
      {
        env: {
          ...homeEnv,
          ORCA_DEV_USER_DATA_PATH: profileP,
          ORCA_APP_EXECUTABLE: path.join(checkoutB.dir, 'Electron')
        },
        encoding: 'utf8'
      }
    )
    expect(serveRun.status).toBe(0)
    const updatedProfileShim = readFileSync(path.join(profileP, 'cli', 'bin', shimNames[1]), 'utf8')
    expect(updatedProfileShim).toContain(path.join(checkoutB.dir, 'out', 'cli', 'index.js'))
    expect(
      readFileSync(path.join(profileP, 'cli', 'bin', shimNames[1])).equals(
        originalShims[shimNames[1]]
      )
    ).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'single-quotes POSIX wrapper paths so $(), backticks, $VAR, and apostrophes stay literal',
    () => {
      const subshellMarker = path.join(root, 'subshell-ran')
      const backtickMarker = path.join(root, 'backtick-ran')
      const trickyCheckout = path.join(
        root,
        `repo $(touch ${subshellMarker}) \`touch ${backtickMarker}\` $EXPANDED it's`
      )
      const trickyProfile = path.join(root, `profile $(touch ${subshellMarker}) $EXPANDED it's`)
      const trickyElectron = path.join(root, `electron $EXPANDED it's`)
      mkdirSync(path.join(trickyCheckout, 'out', 'cli'), { recursive: true })
      writeFileSync(
        path.join(trickyCheckout, 'out', 'cli', 'index.js'),
        'process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), userData: process.env.ORCA_USER_DATA_PATH, appExecutable: process.env.ORCA_APP_EXECUTABLE }))'
      )

      const { userDataBinDir } = prepareDevCliTerminalWrappers({
        repoRoot: trickyCheckout,
        userDataPath: trickyProfile,
        electronExecutable: trickyElectron
      })

      const result = spawnSync(
        'bash',
        [path.join(userDataBinDir, 'orca-dev'), 'status', '--json'],
        {
          env: {
            PATH: `${path.dirname(nodeExecutable)}${path.delimiter}${process.env.PATH ?? '/usr/bin:/bin'}`,
            EXPANDED: 'SHOULD_NOT_EXPAND'
          },
          encoding: 'utf8'
        }
      )
      expect(result.status).toBe(0)
      expect(existsSync(subshellMarker)).toBe(false)
      expect(existsSync(backtickMarker)).toBe(false)
      expect(JSON.parse(result.stdout)).toEqual({
        argv: ['status', '--json'],
        userData: trickyProfile,
        appExecutable: trickyElectron
      })
    }
  )

  it('escapes control characters in the in-session stderr notice', () => {
    const profileP = path.join(root, 'notice-profile')
    const rawCliCommand = `/tmp/fake\x1b[31m\n\r\x9b2J/orca`
    const run = spawnSync(nodeExecutable, [checkoutA.launcher, 'status'], {
      env: {
        ...homeEnv,
        ORCA_CLI_COMMAND: rawCliCommand,
        ORCA_USER_DATA_PATH: path.join(root, 'real-profile'),
        ORCA_DEV_USER_DATA_PATH: profileP,
        ORCA_APP_EXECUTABLE: path.join(checkoutA.dir, 'Electron')
      },
      encoding: 'utf8'
    })
    expect(run.status).toBe(0)
    expect(run.stderr.trim().split('\n')).toHaveLength(1)
    expect(run.stderr).not.toContain('\x1b')
    expect(run.stderr).not.toContain('\x9b')
    expect(run.stderr).not.toContain('\r')
    expect(run.stderr).toContain('\\x1b[31m\\x0a\\x0d\\x9b2J')
  })
})
