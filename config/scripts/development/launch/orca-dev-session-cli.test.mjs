import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const projectDir = path.resolve(import.meta.dirname, '../../../..')
const launcherFile = 'config/scripts/development/launch/orca-dev.mjs'

// The launcher picks the CLI that a command reaches, so a wrong pick can write to the real app.
describe.skipIf(process.platform === 'win32')(
  "orca-dev and a session's own CLI",
  { timeout: 60_000 },
  () => {
    const root = mkdtempSync(path.join(tmpdir(), 'orca-dev-handoff-'))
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
    const releaseSession = {
      ORCA_CLI_COMMAND: releaseCli,
      ORCA_USER_DATA_PATH: path.join(root, 'real-app-profile')
    }
    const devSessionProfile = path.join(root, 'dev-session-profile')
    // What a dev app's session inherits: its own profile twice, and the dev app's checkout.
    const devSession = {
      ORCA_CLI_COMMAND: devSessionCli,
      ORCA_USER_DATA_PATH: devSessionProfile,
      ORCA_DEV_USER_DATA_PATH: devSessionProfile,
      ORCA_DEV_REPO_ROOT: path.join(root, 'dev-app-checkout')
    }
    const throwaway = path.join(root, 'throwaway-profile')

    // A login shell put shadow-bin ahead of both sessions' own CLI directories.
    const run = (command, env) => {
      const pathDirs = [
        shadowBin,
        path.dirname(releaseCli),
        path.dirname(devSessionCli),
        path.dirname(process.execPath),
        '/usr/bin',
        '/bin'
      ]
      const result = spawnSync(command[0], [...command.slice(1), 'repo', 'add', 'x'], {
        env: {
          PATH: pathDirs.join(path.delimiter),
          ORCA_APP_EXECUTABLE: path.join(root, 'Electron'),
          ...env
        },
        encoding: 'utf8'
      })
      return { stdout: result.stdout, stderr: result.stderr }
    }

    it('keeps explicit runs of this launcher on its own dev build', () => {
      const cases = [
        {
          command: [process.execPath, launcher],
          env: { ORCA_DEV_USER_DATA_PATH: throwaway },
          profile: throwaway
        },
        { command: [process.execPath, launcher], env: {}, profile: recordedProfile },
        { command: [process.execPath, offPathLink], env: {}, profile: recordedProfile },
        { command: [offPathLink], env: {}, profile: recordedProfile },
        { command: ['orca-dev'], env: {}, profile: recordedProfile },
        { command: ['orca'], env: { ORCA_DEV_USER_DATA_PATH: throwaway }, profile: throwaway }
      ]
      for (const { command, env, profile } of cases) {
        expect(run(command, { ...releaseSession, ...env })).toEqual({
          stdout: `dev repo add x profile=${profile}`,
          stderr: ''
        })
      }
      expect(run(['orca-dev'], { ...devSession, ORCA_DEV_USER_DATA_PATH: throwaway }).stdout).toBe(
        `dev repo add x profile=${throwaway}`
      )
    })

    it("hands a bare name that PATH shadowed to the session's CLI, and says so", () => {
      expect(run(['orca'], releaseSession)).toEqual({
        stdout: 'release session repo add x',
        stderr: `orca: running this session's CLI, ${releaseCli}\n`
      })
      expect(run(['orca-dev'], devSession)).toEqual({
        stdout: 'dev session repo add x',
        stderr: `orca-dev: running this session's CLI, ${devSessionCli}\n`
      })
    })
  }
)
