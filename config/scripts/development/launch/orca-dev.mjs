#!/usr/bin/env node

import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  prepareDevCliReplayWrapper,
  prepareDevCliTerminalWrappers
} from './dev-cli-terminal-wrapper.mjs'
import { resolveDevCliUserDataPath } from '../instance-isolation/dev-instance-isolation.mjs'

const scriptPath = realpathSync(import.meta.filename)
const scriptDir = path.dirname(scriptPath)
const repoRoot = path.resolve(scriptDir, '..', '..', '..', '..')
// Why: this checkout's build unless ORCA_DEV_CLI_ENTRY_PATH names another entry; an inherited
// ORCA_APP_EXECUTABLE likewise picks the app that `open`/`serve` start.
const cliEntry =
  process.env.ORCA_DEV_CLI_ENTRY_PATH ?? path.join(repoRoot, 'out', 'cli', 'index.js')

// Why: a production `orca` launcher marks its hop with this; it means nothing to the dev CLI.
delete process.env.ORCA_CLI_HANDOFF

if (!existsSync(cliEntry)) {
  console.error("orca-dev: CLI not built yet. Run 'pnpm run build:cli' first.")
  process.exit(1)
}

// Why: target the profile this checkout's `pnpm dev` uses (per-worktree in linked worktrees).
process.env.ORCA_USER_DATA_PATH = resolveDevCliUserDataPath({ repoRoot })
// Why: in a session this is easy to mistake for the session's own CLI; stderr keeps stdout parseable.
if (process.env.ORCA_CLI_COMMAND) {
  console.error(
    `orca-dev: running dev CLI ${printable(cliEntry)} on profile ${printable(process.env.ORCA_USER_DATA_PATH)}, not this session's CLI (ORCA_CLI_COMMAND=${printable(process.env.ORCA_CLI_COMMAND)})`
  )
}
// Why: custom dev profiles do not necessarily contain "orca-dev" in their path; carry explicit provenance into the CLI.
process.env.ORCA_DEV_CLI_INVOCATION = '1'

const electronExecutable = getElectronExecutable()
if (!process.env.ORCA_APP_EXECUTABLE && isRunnableFile(electronExecutable)) {
  process.env.ORCA_APP_EXECUTABLE = electronExecutable
  process.env.ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT = '1'
}

// Why: headless `orca-dev serve` skips the Electron dev runner that normally installs terminal CLI
// shims. Other commands must not repoint shims that another checkout's app or server put there.
prepareDevCliTerminalWrappers({
  repoRoot,
  userDataPath: process.env.ORCA_USER_DATA_PATH,
  electronExecutable: process.env.ORCA_APP_EXECUTABLE ?? electronExecutable,
  replaceOtherCheckouts: process.argv.slice(2).find((arg) => !arg.startsWith('-')) === 'serve'
})
// Why: the CLI puts ORCA_CLI_COMMAND in recovery and next-step commands; the session's value would
// send those to the session's runtime. Replay this exact CLI entry on this profile instead.
if (process.env.ORCA_CLI_COMMAND) {
  process.env.ORCA_CLI_COMMAND = prepareDevCliReplayWrapper({
    repoRoot,
    userDataPath: process.env.ORCA_USER_DATA_PATH,
    electronExecutable: process.env.ORCA_APP_EXECUTABLE ?? electronExecutable,
    cliPath: path.resolve(cliEntry)
  })
}

const result = spawnSync(process.execPath, [cliEntry, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: process.env
})

if (result.signal) {
  process.kill(process.pid, result.signal)
}
process.exit(result.status ?? (result.error ? 1 : 0))

function getElectronExecutable() {
  if (process.platform === 'win32') {
    return path.join(repoRoot, 'node_modules', 'electron', 'dist', 'electron.exe')
  }
  return path.join(repoRoot, 'node_modules', '.bin', 'electron')
}

function isRunnableFile(candidate) {
  try {
    const stats = statSync(candidate)
    if (!stats.isFile()) {
      return false
    }
    if (process.platform === 'win32') {
      return true
    }
    accessSync(candidate, constants.X_OK)
    return true
  } catch {
    return false
  }
}

// Quoted, with control characters escaped so an environment value cannot rewrite the terminal.
function printable(value) {
  return JSON.stringify(value ?? '').replace(
    /[\u007f-\u009f\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}
