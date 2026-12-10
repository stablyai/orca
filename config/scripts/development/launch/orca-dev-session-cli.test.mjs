import { spawnSync } from 'node:child_process'
import {
  chmodSync,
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

const projectDir = path.resolve(import.meta.dirname, '../../../..')
const launcherFile = 'config/scripts/development/launch/orca-dev.mjs'
const nodeExecutable = process.env.ORCA_TEST_NODE_EXECUTABLE ?? process.execPath

// Inside an Orca session ORCA_CLI_COMMAND names the session's own (possibly real) app; orca-dev must never run it.
describe.skipIf(process.platform === 'win32')(
  'orca-dev inside a session',
  { timeout: 60_000 },
  () => {
    let root
    let launcher
    let sessionRan
    let sessionCli
    let sameNameLink
    let profile

    beforeAll(() => {
      root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orca-dev-session-cli-')))
      for (const file of [
        launcherFile,
        'config/scripts/development/launch/dev-cli-terminal-wrapper.mjs',
        'config/scripts/development/instance-isolation/dev-instance-isolation.mjs'
      ]) {
        mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
        copyFileSync(path.join(projectDir, file), path.join(root, file))
      }
      launcher = path.join(root, launcherFile)
      mkdirSync(path.join(root, 'out', 'cli'), { recursive: true })
      writeFileSync(
        path.join(root, 'out', 'cli', 'index.js'),
        'process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), profile: process.env.ORCA_USER_DATA_PATH, cliCommand: process.env.ORCA_CLI_COMMAND }))'
      )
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
    })

    afterAll(() => {
      if (root) {
        rmSync(root, { recursive: true, force: true })
      }
    })

    it("runs this checkout's dev build, never the session's CLI, and says so on stderr only", () => {
      for (const entry of [launcher, sameNameLink]) {
        const result = spawnSync(nodeExecutable, [entry, 'repo', 'add', 'x'], {
          env: {
            PATH: `${path.dirname(sessionCli)}${path.delimiter}/usr/bin${path.delimiter}/bin`,
            HOME: path.join(root, 'home'),
            ORCA_CLI_COMMAND: sessionCli,
            ORCA_USER_DATA_PATH: path.join(root, 'real-app-profile'),
            ORCA_DEV_USER_DATA_PATH: profile,
            ORCA_APP_EXECUTABLE: path.join(root, 'Electron')
          },
          encoding: 'utf8'
        })
        expect(result.status).toBe(0)
        // Recovery commands the CLI prints must replay through this launcher, not the session's CLI.
        expect(JSON.parse(result.stdout)).toEqual({
          argv: ['repo', 'add', 'x'],
          profile,
          cliCommand: launcher
        })
        expect(result.stderr.trim().split('\n')).toHaveLength(1)
        expect(result.stderr).toContain(profile)
        expect(result.stderr).toContain(sessionCli)
        expect(existsSync(sessionRan)).toBe(false)
      }
    })
  }
)
