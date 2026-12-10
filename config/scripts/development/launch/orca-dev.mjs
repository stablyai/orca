#!/usr/bin/env node

import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  isRuntimeStartingDevCliCommand,
  prepareDevCliTerminalWrappers
} from './dev-cli-terminal-wrapper.mjs'
import {
  canonicalizeFilesystemPath,
  resolveDevCliUserDataPath
} from '../instance-isolation/dev-instance-isolation.mjs'

const scriptPath = realpathSync(import.meta.filename)
const scriptDir = path.dirname(scriptPath)
const repoRoot = path.resolve(scriptDir, '..', '..', '..', '..')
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
// Why: runtimes started by `orca-dev open`/`serve` export their owning checkout to sessions.
process.env.ORCA_DEV_REPO_ROOT = canonicalizeFilesystemPath(repoRoot)
// Why: in a session this is easy to mistake for the session's own CLI; stderr keeps stdout parseable.
if (process.env.ORCA_CLI_COMMAND) {
  console.error(
    `orca-dev: running this checkout's dev build on profile ${sanitizeTerminalText(process.env.ORCA_USER_DATA_PATH)}, not this session's CLI (ORCA_CLI_COMMAND=${sanitizeTerminalText(process.env.ORCA_CLI_COMMAND)})`
  )
  // Why: the CLI puts ORCA_CLI_COMMAND in recovery commands; replay them through this launcher,
  // not the session's CLI. Windows never forwarded to it, and a .mjs path is not runnable there.
  if (process.platform !== 'win32') {
    process.env.ORCA_CLI_COMMAND = scriptPath
  }
}
// Why: custom dev profiles do not necessarily contain "orca-dev" in their path; carry explicit provenance into the CLI.
process.env.ORCA_DEV_CLI_INVOCATION = '1'

const electronExecutable = getElectronExecutable()
if (!process.env.ORCA_APP_EXECUTABLE && isRunnableFile(electronExecutable)) {
  process.env.ORCA_APP_EXECUTABLE = electronExecutable
  process.env.ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT = '1'
}

const cliArgs = process.argv.slice(2)
// Why: only runtime-starting commands (`serve`/`open`) should write `<profile>/cli/bin` shims;
// read-only and subcommand runs must not repoint another checkout's profile shims.
prepareDevCliTerminalWrappers({
  repoRoot,
  userDataPath: process.env.ORCA_USER_DATA_PATH,
  electronExecutable: process.env.ORCA_APP_EXECUTABLE ?? electronExecutable,
  writeUserDataBin: isRuntimeStartingDevCliCommand(cliArgs)
})

const result = spawnSync(process.execPath, [cliEntry, ...cliArgs], {
  stdio: 'inherit',
  env: process.env
})

if (result.signal) {
  process.kill(process.pid, result.signal)
}
process.exit(result.status ?? (result.error ? 1 : 0))

function sanitizeTerminalText(value) {
  return Array.from(value, (char) => {
    const code = char.codePointAt(0)
    return code < 0x20 || (code >= 0x7f && code <= 0x9f)
      ? `\\x${code.toString(16).padStart(2, '0')}`
      : char
  }).join('')
}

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
