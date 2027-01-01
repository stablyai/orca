import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  prepareDevCliTerminalWrappers,
  DEV_CLI_NOT_BUILT_HINT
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

  beforeAll(() => {
    root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'orca-dev-shim-guard-')))
    const homeRoot = path.join(root, 'home')
    mkdirSync(homeRoot, { recursive: true })
    homeEnv = baseProcessEnv(homeRoot)
    checkoutA = createFakeCheckout(root, 'checkout-a')
  })

  afterAll(() => {
    if (root) {
      rmSync(root, { recursive: true, force: true })
    }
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

  it.skipIf(process.platform !== 'win32')(
    'switches Windows .cmd wrappers to UTF-8 and restores code page for non-ASCII paths',
    () => {
      const unicodeCheckout = path.join(root, '开源贡献 Jörg')
      const unicodeProfile = path.join(root, 'profile-开源')
      const cliEntry = path.join(unicodeCheckout, 'out', 'cli', 'index.js')
      mkdirSync(path.dirname(cliEntry), { recursive: true })
      writeFileSync(
        cliEntry,
        'process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), userData: process.env.ORCA_USER_DATA_PATH }))'
      )

      const { userDataBinDir } = prepareDevCliTerminalWrappers({
        repoRoot: unicodeCheckout,
        userDataPath: unicodeProfile,
        electronExecutable: nodeExecutable
      })
      const wrapper = path.join(userDataBinDir, 'orca.cmd')
      writeFileSync(
        path.join(unicodeCheckout, 'chcp.cmd'),
        '@echo CWD_CHCP_HIJACKED\r\n@exit /b 99\r\n',
        'utf8'
      )
      const runWithCp437 = () =>
        spawnSync(
          'cmd.exe',
          [
            '/d',
            '/v:on',
            '/c',
            `""%SystemRoot%\\System32\\chcp.com" 437 >nul & call "${wrapper}" status --json & set "E=!errorlevel!" & echo. & echo AFTER_EXIT=!E! & "%SystemRoot%\\System32\\chcp.com""`
          ],
          {
            cwd: unicodeCheckout,
            encoding: 'utf8',
            env: {
              ...homeEnv,
              PATH: `${path.dirname(nodeExecutable)}${path.delimiter}${process.env.PATH ?? ''}`,
              ORCA_RESTORE_CODE_PAGE: '" & echo CMD_INJECTED_MARKER & "'
            },
            windowsHide: true,
            windowsVerbatimArguments: true
          }
        )

      const ok = runWithCp437()
      expect(ok.stderr).toBe('')
      expect(ok.stdout).not.toContain('CMD_INJECTED_MARKER')
      expect(ok.stdout).not.toContain('CWD_CHCP_HIJACKED')
      const [payloadLine, ...okRest] = ok.stdout.split(/\r?\n/)
      expect(JSON.parse(payloadLine)).toEqual({
        argv: ['status', '--json'],
        userData: unicodeProfile
      })
      expect(okRest.join('\n')).toMatch(/AFTER_EXIT=0\b/)
      expect(okRest.join('\n')).toMatch(/:\s*437\b/)

      rmSync(cliEntry)
      const missing = runWithCp437()
      expect(missing.stderr).toContain(DEV_CLI_NOT_BUILT_HINT)
      expect(missing.stdout).toMatch(/AFTER_EXIT=1\b/)
      expect(missing.stdout).toMatch(/:\s*437\b/)

      const inheritedMissing = spawnSync('cmd.exe', ['/d', '/c', wrapper, 'status'], {
        encoding: 'utf8',
        env: {
          ...homeEnv,
          PATH: `${path.dirname(nodeExecutable)}${path.delimiter}${process.env.PATH ?? ''}`,
          ERRORLEVEL: '0'
        },
        windowsHide: true
      })
      expect(inheritedMissing.status).toBe(1)
    }
  )
})
