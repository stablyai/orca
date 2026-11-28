import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { getSharedDevUserDataPath } from '../instance-isolation/dev-instance-isolation.mjs'

const projectDir = path.resolve(import.meta.dirname, '../../../..')
const launcherFile = 'config/scripts/development/launch/orca-dev.mjs'

// The launcher must never send a command to a runtime the caller did not ask for, such as the real app.
describe.skipIf(process.platform === 'win32')(
  "orca-dev and a session's own CLI",
  { timeout: 120_000 },
  () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orca-dev-handoff-')))
    afterAll(() => rmSync(root, { recursive: true, force: true }))
    for (const file of [
      launcherFile,
      'config/scripts/development/launch/dev-cli-terminal-wrapper.mjs',
      'config/scripts/development/instance-isolation/dev-instance-isolation.mjs'
    ]) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      copyFileSync(path.join(projectDir, file), path.join(root, file))
    }
    const launcher = path.join(root, launcherFile)
    chmodSync(launcher, 0o755)
    mkdirSync(path.join(root, 'out', 'cli'), { recursive: true })
    writeFileSync(
      path.join(root, 'out', 'cli', 'index.js'),
      'process.stdout.write("dev " + process.argv.slice(2).join(" ") + " profile=" + process.env.ORCA_USER_DATA_PATH)'
    )
    const recordedProfile = path.join(root, 'recorded-profile')
    mkdirSync(recordedProfile)
    writeFileSync(
      path.join(root, 'out', 'dev-instance.json'),
      JSON.stringify({ userData: recordedProfile, profile: 'shared' })
    )
    /** @param {string} dir @param {string} name */
    const linkLauncher = (dir, name) => {
      mkdirSync(dir, { recursive: true })
      symlinkSync(launcher, path.join(dir, name))
      return path.join(dir, name)
    }
    const shadowBin = path.join(root, 'shadow-bin')
    linkLauncher(shadowBin, 'orca')
    linkLauncher(shadowBin, 'orca-dev')
    const offPathLink = linkLauncher(path.join(root, 'other-checkout', 'bin'), 'orca')
    /** @param {string} kind @param {string} name */
    const sessionCli = (kind, name) => {
      const cli = path.join(root, `${kind}-session-bin`, name)
      mkdirSync(path.dirname(cli), { recursive: true })
      writeFileSync(cli, `#!/bin/sh\nprintf "${kind} session %s" "$*"\n`)
      chmodSync(cli, 0o755)
      return cli
    }
    const releaseCli = sessionCli('release', 'orca')
    const devSessionCli = sessionCli('dev', 'orca-dev')
    const home = path.join(root, 'home')
    const sharedProfile = getSharedDevUserDataPath({ HOME: home, XDG_CONFIG_HOME: home })
    const releaseSession = {
      ORCA_CLI_COMMAND: releaseCli,
      ORCA_USER_DATA_PATH: path.join(root, 'real-app-profile')
    }
    const devSessionProfile = path.join(root, 'dev-session-profile')
    /** What a dev app's session inherits: its own profile twice, and the dev app's checkout. @param {string} checkout */
    const devSession = (checkout) => ({
      ORCA_CLI_COMMAND: devSessionCli,
      ORCA_USER_DATA_PATH: devSessionProfile,
      ORCA_DEV_USER_DATA_PATH: devSessionProfile,
      ORCA_DEV_REPO_ROOT: checkout
    })
    const throwaway = path.join(root, 'throwaway-profile')
    const tail = [
      path.dirname(releaseCli),
      path.dirname(devSessionCli),
      path.dirname(process.execPath)
    ]

    // By default a login shell put shadow-bin ahead of both sessions' own CLI directories.
    const run = (command, env, { pathDirs = [shadowBin, ...tail], cwd = root } = {}) => {
      const result = spawnSync(command[0], [...command.slice(1), 'repo', 'add', 'x'], {
        cwd,
        env: {
          PATH: [...pathDirs, '/usr/bin', '/bin'].join(path.delimiter),
          HOME: home,
          XDG_CONFIG_HOME: home,
          ORCA_APP_EXECUTABLE: path.join(root, 'Electron'),
          ...env
        },
        encoding: 'utf8'
      })
      return { status: result.status, stdout: result.stdout, stderr: result.stderr }
    }

    it('runs the dev build when the caller named it, or when it reaches the session profile', () => {
      const cases = [
        {
          command: [process.execPath, launcher],
          env: { ORCA_DEV_USER_DATA_PATH: throwaway },
          profile: throwaway
        },
        { command: [process.execPath, launcher], env: {}, profile: recordedProfile },
        {
          command: [process.execPath, launcher],
          env: { ORCA_DEV_PROFILE: 'shared' },
          profile: sharedProfile
        },
        { command: ['orca-dev'], env: {}, profile: recordedProfile }
      ]
      for (const { command, env, profile } of cases) {
        expect(run(command, { ...releaseSession, ...env })).toEqual({
          status: 0,
          stdout: `dev repo add x profile=${profile}`,
          stderr: ''
        })
      }
      expect(run(['orca-dev'], devSession(root))).toEqual({
        status: 0,
        stdout: `dev repo add x profile=${devSessionProfile}`,
        stderr: ''
      })
    })

    it("stops, naming both commands, when reached under the session CLI's name for another profile", () => {
      const relativeTail = ['shadow-bin', ...tail]
      const cases = [
        { command: ['orca'], env: releaseSession, cli: releaseCli },
        {
          command: ['orca'],
          env: releaseSession,
          cli: releaseCli,
          opts: { pathDirs: relativeTail }
        },
        {
          command: ['orca'],
          env: releaseSession,
          cli: releaseCli,
          opts: { pathDirs: ['', ...tail], cwd: shadowBin }
        },
        { command: [process.execPath, offPathLink], env: releaseSession, cli: releaseCli },
        {
          command: ['orca'],
          env: { ...releaseSession, ORCA_DEV_PROFILE: 'shared' },
          cli: releaseCli
        },
        {
          command: ['orca'],
          env: { ...releaseSession, ORCA_DEV_USER_DATA_PATH: throwaway },
          cli: releaseCli
        },
        {
          command: ['orca-dev'],
          env: devSession(path.join(root, 'dev-app-checkout')),
          cli: devSessionCli
        }
      ]
      for (const { command, env, cli, opts } of cases) {
        const result = run(command, env, opts)
        expect(result).toMatchObject({ status: 2, stdout: '' })
        expect(result.stderr).toContain(cli)
        expect(result.stderr).toContain(launcher)
      }
      const invalid = run(['orca'], { ...releaseSession, ORCA_DEV_PROFILE: 'bogus' })
      expect(invalid).toMatchObject({ status: 1, stdout: '' })
      expect(invalid.stderr).toContain('ORCA_DEV_PROFILE must be one of')
    })
  }
)
