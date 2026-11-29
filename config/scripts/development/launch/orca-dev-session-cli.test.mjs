import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getSharedDevUserDataPath } from '../instance-isolation/dev-instance-isolation.mjs'
import { prepareDevCliTerminalWrappers } from './dev-cli-terminal-wrapper.mjs'

const projectDir = path.resolve(import.meta.dirname, '../../../..')
const launcherFile = 'config/scripts/development/launch/orca-dev.mjs'
const nodeExecutable = process.env.ORCA_TEST_NODE_EXECUTABLE ?? process.execPath

// Inside an Orca session, orca-dev must reach neither the session's own CLI nor another checkout's profile or shims.
describe.skipIf(process.platform === 'win32')(
  'orca-dev inside a session',
  { timeout: 120_000 },
  () => {
    /** @type {string} */
    let root
    /** @type {Record<string, string>} */
    const fx = {}

    /** @param {string} name */
    const makeCheckout = (name) => {
      const checkout = path.join(root, name)
      for (const file of [
        launcherFile,
        'config/scripts/development/launch/dev-cli-terminal-wrapper.mjs',
        'config/scripts/development/instance-isolation/dev-instance-isolation.mjs'
      ]) {
        mkdirSync(path.dirname(path.join(checkout, file)), { recursive: true })
        copyFileSync(path.join(projectDir, file), path.join(checkout, file))
      }
      mkdirSync(path.join(checkout, 'out', 'cli'), { recursive: true })
      writeFileSync(
        path.join(checkout, 'out', 'cli', 'index.js'),
        'process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), profile: process.env.ORCA_USER_DATA_PATH, cliCommand: process.env.ORCA_CLI_COMMAND }))'
      )
      // The profile this checkout's dev app last used, which the CLI follows by default.
      const recorded = path.join(root, `${name}-recorded-profile`)
      mkdirSync(recorded)
      writeFileSync(
        path.join(checkout, 'out', 'dev-instance.json'),
        JSON.stringify({ userData: recorded, profile: 'shared' })
      )
      return checkout
    }

    beforeAll(() => {
      root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orca-dev-session-cli-')))
      fx.checkoutA = makeCheckout('checkout-a')
      fx.checkoutB = makeCheckout('checkout-b')
      fx.launcherA = path.join(fx.checkoutA, launcherFile)
      fx.launcherB = path.join(fx.checkoutB, launcherFile)
      fx.recordedA = path.join(root, 'checkout-a-recorded-profile')
      fx.recordedB = path.join(root, 'checkout-b-recorded-profile')
      // A repo-installed /usr/local/bin/orca-dev symlink, and a symlinked spelling of checkout A.
      fx.installedB = path.join(root, 'usr-local-bin', 'orca-dev')
      mkdirSync(path.dirname(fx.installedB))
      symlinkSync(fx.launcherB, fx.installedB)
      fx.checkoutALink = path.join(root, 'checkout-a-link')
      symlinkSync(fx.checkoutA, fx.checkoutALink)
      fx.home = path.join(root, 'home')
      fx.sessionProfile = path.join(root, 'session-a-profile')
      fx.sessionShim = path.join(fx.sessionProfile, 'cli', 'bin', 'orca-dev')
      fx.cliA = path.join(fx.checkoutA, 'out', 'cli', 'index.js')
      fx.sessionRan = path.join(root, 'session-cli-ran')
      fx.markerCli = path.join(root, 'session-bin', 'orca')
      mkdirSync(path.dirname(fx.markerCli))
      writeFileSync(fx.markerCli, `#!/bin/sh\ntouch "${fx.sessionRan}"\nprintf session\n`)
      chmodSync(fx.markerCli, 0o755)
    })
    afterAll(() => rmSync(root, { recursive: true, force: true }))

    // Session A's dev app or server put its shims in its profile.
    const installSessionShims = () =>
      prepareDevCliTerminalWrappers({
        repoRoot: fx.checkoutA,
        userDataPath: fx.sessionProfile,
        electronExecutable: path.join(root, 'Electron')
      })
    const sessionShimsRunA = () =>
      ['orca-dev', 'orca'].every((name) =>
        readFileSync(path.join(fx.sessionProfile, 'cli', 'bin', name), 'utf8').includes(fx.cliA)
      )
    /** @param {string[]} command @param {Record<string, string>} env */
    const run = (command, env) => {
      const result = spawnSync(nodeExecutable, command, {
        env: {
          PATH: `/usr/bin${path.delimiter}/bin`,
          HOME: fx.home,
          XDG_CONFIG_HOME: fx.home,
          ORCA_APP_EXECUTABLE: path.join(root, 'Electron'),
          ...env
        },
        encoding: 'utf8'
      })
      return { status: result.status, stdout: result.stdout, stderr: result.stderr }
    }
    /** What session A exports to its children; a dev app also exports ORCA_DEV_REPO_ROOT. */
    const sessionA = () => ({
      ORCA_CLI_COMMAND: fx.sessionShim,
      ORCA_USER_DATA_PATH: fx.sessionProfile,
      ORCA_DEV_USER_DATA_PATH: fx.sessionProfile
    })

    it("never runs the session's CLI, and names the dev profile on stderr only", () => {
      const profile = path.join(root, 'explicit-profile')
      const altEntry = path.join(root, 'alt$BUILD', 'index.js')
      mkdirSync(path.dirname(altEntry))
      writeFileSync(
        altEntry,
        'process.stdout.write(JSON.stringify({ alt: true, argv: process.argv.slice(2), profile: process.env.ORCA_USER_DATA_PATH, cliCommand: process.env.ORCA_CLI_COMMAND }))'
      )
      for (const entryEnv of [{}, { ORCA_DEV_CLI_ENTRY_PATH: altEntry }]) {
        const result = run([fx.launcherA, 'repo', 'add', 'x'], {
          ORCA_CLI_COMMAND: fx.markerCli,
          ORCA_USER_DATA_PATH: path.join(root, 'real-app-profile'),
          ORCA_DEV_USER_DATA_PATH: profile,
          ...entryEnv
        })
        expect(result.status).toBe(0)
        const output = JSON.parse(result.stdout)
        expect(output).toMatchObject({ argv: ['repo', 'add', 'x'], profile })
        expect(result.stderr.trim().split('\n')).toHaveLength(1)
        expect(result.stderr).toContain(profile)
        expect(result.stderr).toContain(fx.markerCli)
        // Recovery and next-step commands the CLI prints replay the same entry on the same profile.
        expect(path.basename(output.cliCommand)).toBe('orca-dev')
        const replay = spawnSync(output.cliCommand, ['repo', 'list'], {
          env: {
            PATH: `${path.dirname(nodeExecutable)}${path.delimiter}/usr/bin${path.delimiter}/bin`,
            // A replay started from the parent session still inherits the session's value.
            ORCA_CLI_COMMAND: fx.markerCli
          },
          encoding: 'utf8'
        })
        expect(JSON.parse(replay.stdout)).toMatchObject({
          ...(entryEnv.ORCA_DEV_CLI_ENTRY_PATH ? { alt: true } : {}),
          argv: ['repo', 'list'],
          profile,
          cliCommand: output.cliCommand
        })
      }
      expect(existsSync(fx.sessionRan)).toBe(false)
    })

    it("picks this checkout's own profile and leaves another checkout's session shims alone", () => {
      const shared = getSharedDevUserDataPath({ HOME: fx.home, XDG_CONFIG_HOME: fx.home })
      const cases = [
        // (a) a headless `orca-dev serve` session exports no ORCA_DEV_REPO_ROOT.
        { command: [fx.launcherB], env: sessionA(), profile: fx.recordedB },
        // (b) a repo-installed orca-dev from another checkout, or this one, in a dev app's session.
        {
          command: [fx.installedB],
          env: { ...sessionA(), ORCA_DEV_REPO_ROOT: fx.checkoutA },
          profile: fx.recordedB
        },
        {
          command: [fx.launcherA],
          env: { ...sessionA(), ORCA_DEV_REPO_ROOT: fx.checkoutA },
          profile: fx.sessionProfile
        },
        // (c) an explicit profile in the dev app's own checkout wins.
        {
          command: [fx.launcherA],
          env: { ...sessionA(), ORCA_DEV_REPO_ROOT: fx.checkoutA, ORCA_DEV_PROFILE: 'shared' },
          profile: shared
        },
        // (d) other spellings of the same paths.
        {
          command: [fx.launcherB],
          env: {
            ...sessionA(),
            ORCA_DEV_REPO_ROOT: fx.checkoutA,
            ORCA_DEV_USER_DATA_PATH: `${fx.sessionProfile}/`
          },
          profile: fx.recordedB
        },
        {
          command: [fx.launcherA],
          env: { ...sessionA(), ORCA_DEV_REPO_ROOT: fx.checkoutALink },
          profile: fx.sessionProfile
        },
        // A read-only command from checkout B, explicitly on session A's profile.
        {
          command: [fx.launcherB],
          env: { ORCA_DEV_USER_DATA_PATH: fx.sessionProfile },
          profile: fx.sessionProfile
        }
      ]
      for (const { command, env, profile } of cases) {
        installSessionShims()
        const result = run([...command, 'repo', 'list'], env)
        expect(result).toMatchObject({ status: 0 })
        expect(JSON.parse(result.stdout)).toMatchObject({ argv: ['repo', 'list'], profile })
        expect(sessionShimsRunA()).toBe(true)
      }
    })

    it('rejects an invalid ORCA_DEV_PROFILE even over an inherited profile', () => {
      const result = run([fx.launcherA, 'repo', 'list'], {
        ...sessionA(),
        ORCA_DEV_REPO_ROOT: fx.checkoutA,
        ORCA_DEV_PROFILE: 'bogus'
      })
      expect(result).toMatchObject({ status: 1, stdout: '' })
      expect(result.stderr).toContain('ORCA_DEV_PROFILE must be one of')
    })

    it('lets `serve` install its own shims in the profile it serves', () => {
      installSessionShims()
      const result = run([fx.launcherB, 'serve'], { ORCA_DEV_USER_DATA_PATH: fx.sessionProfile })
      expect(result.status).toBe(0)
      expect(sessionShimsRunA()).toBe(false)
    })
  }
)
