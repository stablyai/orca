#!/usr/bin/env node

import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { prepareDevCliTerminalWrappers } from './dev-cli-terminal-wrapper.mjs'
import {
  resolveDevCliUserDataPath,
  sameFilesystemPath
} from '../instance-isolation/dev-instance-isolation.mjs'

const scriptPath = realpathSync(import.meta.filename)
const scriptDir = path.dirname(scriptPath)
const repoRoot = path.resolve(scriptDir, '..', '..', '..', '..')
const cliEntry =
  process.env.ORCA_DEV_CLI_ENTRY_PATH ?? path.join(repoRoot, 'out', 'cli', 'index.js')

const sessionUserDataPath = process.env.ORCA_USER_DATA_PATH
// Why: target the profile this checkout's `pnpm dev` uses (per-worktree in linked worktrees).
const userDataPath = resolveDevCliUserDataPath({ repoRoot })
refuseSessionCliNameForAnotherRuntime()
delete process.env.ORCA_CLI_HANDOFF

if (!existsSync(cliEntry)) {
  console.error("orca-dev: CLI not built yet. Run 'pnpm run build:cli' first.")
  process.exit(1)
}

process.env.ORCA_USER_DATA_PATH = userDataPath
// Why: custom dev profiles do not necessarily contain "orca-dev" in their path; carry explicit provenance into the CLI.
process.env.ORCA_DEV_CLI_INVOCATION = '1'

const electronExecutable = getElectronExecutable()
if (!process.env.ORCA_APP_EXECUTABLE && isRunnableFile(electronExecutable)) {
  process.env.ORCA_APP_EXECUTABLE = electronExecutable
  process.env.ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT = '1'
}

// Why: headless `orca-dev serve` skips the Electron dev runner that normally installs terminal CLI shims.
prepareDevCliTerminalWrappers({
  repoRoot,
  userDataPath: process.env.ORCA_USER_DATA_PATH,
  electronExecutable: process.env.ORCA_APP_EXECUTABLE ?? electronExecutable
})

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

// Reached under the name of the session's own CLI (a login shell can put this launcher first on
// PATH, or the caller ran a link by that name), the caller may have meant either. Run only when both
// reach the same profile; otherwise stop rather than guess, since a wrong guess can write to another
// runtime, such as the real app from a release session.
function refuseSessionCliNameForAnotherRuntime() {
  const sessionCli = process.env.ORCA_CLI_COMMAND
  const invokedAs = path.basename(process.argv[1] ?? '')
  if (
    !sessionCli ||
    !path.isAbsolute(sessionCli) ||
    invokedAs !== path.basename(sessionCli) ||
    !isRunnableFile(sessionCli) ||
    realpathSync(sessionCli) === scriptPath ||
    (sessionUserDataPath && sameFilesystemPath(sessionUserDataPath, userDataPath))
  ) {
    return
  }
  console.error(
    [
      `${invokedAs}: reached this checkout's dev launcher, not this session's CLI, and they use different profiles, so nothing ran. Run one of:`,
      `  this session's app:         "${sessionCli}" <command>`,
      `  this checkout's dev build:  node "${scriptPath}" <command>`
    ].join('\n')
  )
  process.exit(2)
}
