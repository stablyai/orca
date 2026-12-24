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

const projectDir = path.resolve(import.meta.dirname, '../../../..')
const launcherFile = 'config/scripts/development/launch/orca-dev.mjs'
const nodeExecutable = process.env.ORCA_TEST_NODE_EXECUTABLE ?? process.execPath
const launcherFiles = [
  launcherFile,
  'config/scripts/development/launch/dev-cli-terminal-wrapper.mjs',
  'config/scripts/development/instance-isolation/dev-instance-isolation.mjs'
]

function setupFakeCheckout(dir, checkoutLabel) {
  for (const file of launcherFiles) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    copyFileSync(path.join(projectDir, file), path.join(dir, file))
  }
  mkdirSync(path.join(dir, 'out', 'cli'), { recursive: true })
  writeFileSync(
    path.join(dir, 'out', 'cli', 'index.js'),
    `process.stdout.write(JSON.stringify({ checkout: ${JSON.stringify(checkoutLabel)}, argv: process.argv.slice(2), profile: process.env.ORCA_USER_DATA_PATH, cliCommand: process.env.ORCA_CLI_COMMAND, devInvocation: process.env.ORCA_DEV_CLI_INVOCATION }))`
  )
  return path.join(dir, launcherFile)
}

// Inside an Orca session ORCA_CLI_COMMAND names the session's own (possibly real) app; orca-dev must never run it.
describe.skipIf(process.platform === 'win32')(
  'orca-dev inside a session',
  { timeout: 60_000 },
  () => {
    let root
    let checkoutA
    let launcher
    let checkoutB
    let launcherB
    let sessionRan
    let sessionCli
    let sameNameLink
    let profile
    let basePath

    beforeAll(() => {
      root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orca-dev-session-cli-')))
      checkoutA = path.join(root, 'checkout-a')
      checkoutB = path.join(root, 'checkout-b')
      launcher = setupFakeCheckout(checkoutA, 'A')
      launcherB = setupFakeCheckout(checkoutB, 'B')
      sessionRan = path.join(root, 'session-cli-ran')
      sessionCli = path.join(root, 'session-bin', 'orca')
      mkdirSync(path.dirname(sessionCli))
      writeFileSync(sessionCli, `#!/bin/sh\ntouch "${sessionRan}"\nprintf session\n`)
      chmodSync(sessionCli, 0o755)
      // The name the session's CLI has, which the removed handoff used to forward.
      sameNameLink = path.join(root, 'link-bin', 'orca')
      mkdirSync(path.dirname(sameNameLink))
      symlinkSync(launcher, sameNameLink)
      profile = path.join(root, 'dev-profile')
      basePath = `${path.dirname(nodeExecutable)}${path.delimiter}${path.dirname(sessionCli)}${path.delimiter}/usr/bin${path.delimiter}/bin`
    })

    afterAll(() => {
      if (root) {
        rmSync(root, { recursive: true, force: true })
      }
    })

    it("runs this checkout's dev build, never the session's CLI, and says so on stderr only", () => {
      const expectedReplayShim = path.join(profile, 'cli', 'bin', 'orca-dev')
      for (const entry of [launcher, sameNameLink]) {
        const result = spawnSync(nodeExecutable, [entry, 'repo', 'add', 'x'], {
          env: {
            PATH: basePath,
            HOME: path.join(root, 'home'),
            ORCA_CLI_COMMAND: sessionCli,
            ORCA_USER_DATA_PATH: path.join(root, 'real-app-profile'),
            ORCA_DEV_USER_DATA_PATH: profile,
            ORCA_APP_EXECUTABLE: path.join(root, 'Electron')
          },
          encoding: 'utf8'
        })
        expect(result.status).toBe(0)
        // Recovery commands the CLI prints must replay through the resolved profile's own shim, not the session's CLI.
        expect(JSON.parse(result.stdout)).toEqual({
          checkout: 'A',
          argv: ['repo', 'add', 'x'],
          profile,
          cliCommand: expectedReplayShim,
          devInvocation: '1'
        })
        expect(result.stderr.trim().split('\n')).toHaveLength(1)
        expect(result.stderr).toContain(profile)
        expect(result.stderr).toContain(sessionCli)
        expect(existsSync(sessionRan)).toBe(false)
      }
    })

    it('replays recovery commands on the original profile even after out/dev-instance.json and ORCA_DEV_PROFILE change', () => {
      const profileP = path.join(root, 'replay-profile-p')
      const profileQ = path.join(root, 'replay-profile-q')
      mkdirSync(profileP, { recursive: true })
      mkdirSync(profileQ, { recursive: true })
      const instanceRecord = path.join(checkoutA, 'out', 'dev-instance.json')
      writeFileSync(instanceRecord, JSON.stringify({ userData: profileP, profile: 'worktree' }))

      const firstRun = spawnSync(nodeExecutable, [launcher, 'status'], {
        env: {
          PATH: basePath,
          HOME: path.join(root, 'home'),
          ORCA_CLI_COMMAND: sessionCli,
          ORCA_USER_DATA_PATH: path.join(root, 'real-app-profile'),
          ORCA_APP_EXECUTABLE: path.join(root, 'Electron')
        },
        encoding: 'utf8'
      })
      expect(firstRun.status).toBe(0)
      const expectedShim = path.join(profileP, 'cli', 'bin', 'orca-dev')
      expect(JSON.parse(firstRun.stdout)).toEqual({
        checkout: 'A',
        argv: ['status'],
        profile: profileP,
        cliCommand: expectedShim,
        devInvocation: '1'
      })

      // Later dev app switches out/dev-instance.json to Q and replay shell sets ORCA_DEV_PROFILE=shared.
      writeFileSync(instanceRecord, JSON.stringify({ userData: profileQ, profile: 'worktree' }))
      const replay = spawnSync(
        expectedShim,
        ['orchestration', 'send', '--retry-request', 'req_1'],
        {
          env: {
            PATH: basePath,
            HOME: path.join(root, 'home'),
            ORCA_CLI_COMMAND: sessionCli,
            ORCA_DEV_PROFILE: 'shared',
            ORCA_USER_DATA_PATH: path.join(root, 'real-app-profile')
          },
          encoding: 'utf8'
        }
      )
      expect(replay.status).toBe(0)
      expect(JSON.parse(replay.stdout)).toEqual({
        checkout: 'A',
        argv: ['orchestration', 'send', '--retry-request', 'req_1'],
        profile: profileP,
        cliCommand: expectedShim,
        devInvocation: '1'
      })
    })

    it("refreshes stale pre-D profile shims without clobbering another checkout's CLI target", () => {
      const checkoutACli = path.join(checkoutA, 'out', 'cli', 'index.js')
      const cases = [
        {
          name: 'stale-wrapper-shim',
          content: (profileDir) =>
            `#!/usr/bin/env bash\nexport ORCA_USER_DATA_PATH=${JSON.stringify(profileDir)}\nexport ORCA_DEV_CLI_INVOCATION=1\nexport ORCA_APP_EXECUTABLE=${JSON.stringify(path.join(checkoutA, 'Electron'))}\nexport ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1\nexec node ${JSON.stringify(checkoutACli)} "$@"\n`
        },
        {
          name: 'stale-dev-launcher-shim',
          content: (profileDir) =>
            `#!/usr/bin/env bash\nset -euo pipefail\nELECTRON='${nodeExecutable.replaceAll("'", `'"'"'`)}'\nCLI='${checkoutACli.replaceAll("'", `'"'"'`)}'\nexport ORCA_USER_DATA_PATH='${profileDir.replaceAll("'", `'"'"'`)}'\nif [ -z "\${ORCA_APP_EXECUTABLE:-}" ]; then\n  export ORCA_APP_EXECUTABLE="$ELECTRON"\n  export ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1\nfi\nexport ORCA_NODE_OPTIONS="\${NODE_OPTIONS-}"\nexport ORCA_NODE_REPL_EXTERNAL_MODULE="\${NODE_REPL_EXTERNAL_MODULE-}"\nunset NODE_OPTIONS\nunset NODE_REPL_EXTERNAL_MODULE\nELECTRON_RUN_AS_NODE=1 exec "$ELECTRON" "$CLI" "$@"\n`
        }
      ]

      for (const testCase of cases) {
        const staleProfile = path.join(root, testCase.name)
        const shimPath = path.join(staleProfile, 'cli', 'bin', 'orca-dev')
        mkdirSync(path.dirname(shimPath), { recursive: true })
        writeFileSync(shimPath, testCase.content(staleProfile), 'utf8')
        chmodSync(shimPath, 0o755)

        const runFromB = spawnSync(nodeExecutable, [launcherB, 'status'], {
          env: {
            PATH: basePath,
            HOME: path.join(root, 'home'),
            ORCA_CLI_COMMAND: sessionCli,
            ORCA_USER_DATA_PATH: path.join(root, 'real-app-profile'),
            ORCA_DEV_USER_DATA_PATH: staleProfile,
            ORCA_APP_EXECUTABLE: path.join(checkoutB, 'Electron')
          },
          encoding: 'utf8'
        })
        expect(runFromB.status).toBe(0)
        expect(JSON.parse(runFromB.stdout).cliCommand).toBe(shimPath)

        const refreshedBytes = readFileSync(shimPath, 'utf8')
        expect(refreshedBytes).toContain(checkoutACli)
        expect(refreshedBytes).not.toContain(path.join(checkoutB, 'out', 'cli', 'index.js'))

        const replay = spawnSync(shimPath, ['status'], {
          env: {
            PATH: basePath,
            HOME: path.join(root, 'home'),
            ORCA_CLI_COMMAND: sessionCli
          },
          encoding: 'utf8'
        })
        expect(replay.status).toBe(0)
        expect(JSON.parse(replay.stdout)).toEqual({
          checkout: 'A',
          argv: ['status'],
          profile: staleProfile,
          cliCommand: shimPath,
          devInvocation: '1'
        })
      }
    })

    it('keeps $(), $VAR, and apostrophes literal in the replay shim path', () => {
      const marker = path.join(root, 'replay-dollar-marker')
      const trickyProfile = path.join(root, `profile $EXPANDED $(touch ${marker}) it's`)
      const expectedShim = path.join(trickyProfile, 'cli', 'bin', 'orca-dev')

      const run = spawnSync(nodeExecutable, [launcher, 'status'], {
        env: {
          PATH: basePath,
          HOME: path.join(root, 'home'),
          ORCA_CLI_COMMAND: sessionCli,
          ORCA_USER_DATA_PATH: path.join(root, 'real-app-profile'),
          ORCA_DEV_USER_DATA_PATH: trickyProfile,
          ORCA_APP_EXECUTABLE: path.join(checkoutA, 'Electron')
        },
        encoding: 'utf8'
      })
      expect(run.status).toBe(0)
      expect(JSON.parse(run.stdout).cliCommand).toBe(expectedShim)

      const replay = spawnSync('bash', [expectedShim, 'status'], {
        env: {
          PATH: basePath,
          HOME: path.join(root, 'home'),
          EXPANDED: 'SHOULD_NOT_EXPAND',
          ORCA_CLI_COMMAND: sessionCli
        },
        encoding: 'utf8'
      })
      expect(replay.status).toBe(0)
      expect(existsSync(marker)).toBe(false)
      expect(JSON.parse(replay.stdout)).toEqual({
        checkout: 'A',
        argv: ['status'],
        profile: trickyProfile,
        cliCommand: expectedShim,
        devInvocation: '1'
      })
    })

    it('keeps checkout-local out/bin shims from overwriting an inherited profile-pinned ORCA_CLI_COMMAND', () => {
      const profileP = path.join(root, 'checkout-local-preserve-p')
      const pinnedShim = path.join(profileP, 'cli', 'bin', 'orca-dev')
      const outBinShim = path.join(checkoutA, 'out', 'bin', 'orca-dev')

      const run = spawnSync(nodeExecutable, [launcher, 'status'], {
        env: {
          PATH: basePath,
          HOME: path.join(root, 'home'),
          ORCA_CLI_COMMAND: sessionCli,
          ORCA_USER_DATA_PATH: path.join(root, 'real-app-profile'),
          ORCA_DEV_USER_DATA_PATH: profileP,
          ORCA_APP_EXECUTABLE: path.join(checkoutA, 'Electron')
        },
        encoding: 'utf8'
      })
      expect(run.status).toBe(0)
      expect(readFileSync(outBinShim, 'utf8')).not.toContain('ORCA_CLI_COMMAND')

      const localWrapperRun = spawnSync(outBinShim, ['status'], {
        env: {
          PATH: basePath,
          HOME: path.join(root, 'home'),
          ORCA_CLI_COMMAND: pinnedShim
        },
        encoding: 'utf8'
      })
      expect(localWrapperRun.status).toBe(0)
      expect(JSON.parse(localWrapperRun.stdout).cliCommand).toBe(pinnedShim)
    })
  }
)
