import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

function escapeWindowsBatchValue(value) {
  // Why: cmd.exe expands %NAME% even inside quotes, so literal path percent signs must be doubled.
  return value.replaceAll('%', '%%')
}

// Why single quotes: bash expands $, ` and \ inside double quotes, so such a path would change.
function shellLiteral(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

function devCliWrapper({ userDataPath, electronExecutable, cliPath, cliCommand, platform }) {
  if (platform === 'win32') {
    const runCli = `node "${escapeWindowsBatchValue(cliPath)}" %*`
    const setCliCommand = cliCommand
      ? `set "ORCA_CLI_COMMAND=${escapeWindowsBatchValue(cliCommand)}"\r\n`
      : ''
    const content = `@echo off\r\nset "ORCA_USER_DATA_PATH=${escapeWindowsBatchValue(userDataPath)}"\r\nset "ORCA_DEV_CLI_INVOCATION=1"\r\nset "ORCA_APP_EXECUTABLE=${escapeWindowsBatchValue(electronExecutable)}"\r\nset "ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1"\r\n${setCliCommand}${runCli}\r\n`
    return { runCli, content, names: ['orca-dev.cmd', 'orca.cmd'] }
  }
  const runCli = `exec node ${shellLiteral(cliPath)} "$@"`
  const setCliCommand = cliCommand ? `export ORCA_CLI_COMMAND=${shellLiteral(cliCommand)}\n` : ''
  const content = `#!/usr/bin/env bash\nexport ORCA_USER_DATA_PATH=${shellLiteral(userDataPath)}\nexport ORCA_DEV_CLI_INVOCATION=1\nexport ORCA_APP_EXECUTABLE=${shellLiteral(electronExecutable)}\nexport ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1\n${setCliCommand}${runCli}\n`
  return { runCli, content, names: ['orca-dev', 'orca'] }
}

function writeWrapper(wrapperPath, content, platform) {
  writeFileSync(wrapperPath, content, 'utf8')
  if (platform !== 'win32') {
    chmodSync(wrapperPath, 0o755)
  }
}

export function prepareDevCliTerminalWrappers({
  repoRoot,
  userDataPath,
  electronExecutable,
  platform = process.platform,
  replaceOtherCheckouts = true
}) {
  const binDir = path.join(repoRoot, 'out', 'bin')
  const userDataBinDir = path.join(userDataPath, 'cli', 'bin')
  const cliPath = path.join(repoRoot, 'out', 'cli', 'index.js')
  mkdirSync(binDir, { recursive: true })
  mkdirSync(userDataBinDir, { recursive: true })
  const { runCli, content, names } = devCliWrapper({
    userDataPath,
    electronExecutable,
    cliPath,
    platform
  })
  for (const targetDir of [binDir, userDataBinDir]) {
    for (const commandName of names) {
      const wrapperPath = path.join(targetDir, commandName)
      if (targetDir === binDir || replaceOtherCheckouts || !runsOtherCli(wrapperPath, runCli)) {
        writeWrapper(wrapperPath, content, platform)
      }
    }
  }
  return { binDir, userDataBinDir }
}

/** An `orca-dev` that always runs this CLI entry on this profile, for commands the CLI prints to replay later. */
export function prepareDevCliReplayWrapper({
  repoRoot,
  userDataPath,
  electronExecutable,
  cliPath,
  platform = process.platform
}) {
  // Why one directory per selection: shared wrappers are rewritten by later runs with other profiles.
  const key = createHash('sha256')
    .update(JSON.stringify([userDataPath, cliPath, electronExecutable]))
    .digest('hex')
    .slice(0, 16)
  const dir = path.join(repoRoot, 'out', 'bin', 'replay', key)
  const wrapperPath = path.join(dir, platform === 'win32' ? 'orca-dev.cmd' : 'orca-dev')
  // Why its own path as ORCA_CLI_COMMAND: a replay's own recovery commands must come back here too.
  const { content } = devCliWrapper({
    userDataPath,
    electronExecutable,
    cliPath,
    cliCommand: wrapperPath,
    platform
  })
  mkdirSync(dir, { recursive: true })
  writeWrapper(wrapperPath, content, platform)
  return wrapperPath
}

// A profile's wrappers belong to the checkout whose app or server runs on it; a missing one has no owner.
function runsOtherCli(wrapperPath, runCli) {
  try {
    return !readFileSync(wrapperPath, 'utf8').includes(runCli)
  } catch {
    return false
  }
}
