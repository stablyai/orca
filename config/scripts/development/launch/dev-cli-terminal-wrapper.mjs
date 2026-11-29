import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

function escapeWindowsBatchValue(value) {
  // Why: cmd.exe expands %NAME% even inside quotes, so literal path percent signs must be doubled.
  return value.replaceAll('%', '%%')
}

function devCliWrapper({ userDataPath, electronExecutable, cliPath, platform }) {
  if (platform === 'win32') {
    const runCli = `node "${escapeWindowsBatchValue(cliPath)}" %*`
    const content = `@echo off\r\nset "ORCA_USER_DATA_PATH=${escapeWindowsBatchValue(userDataPath)}"\r\nset "ORCA_DEV_CLI_INVOCATION=1"\r\nset "ORCA_APP_EXECUTABLE=${escapeWindowsBatchValue(electronExecutable)}"\r\nset "ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1"\r\n${runCli}\r\n`
    return { runCli, content, names: ['orca-dev.cmd', 'orca.cmd'] }
  }
  const runCli = `exec node ${JSON.stringify(cliPath)} "$@"`
  const content = `#!/usr/bin/env bash\nexport ORCA_USER_DATA_PATH=${JSON.stringify(userDataPath)}\nexport ORCA_DEV_CLI_INVOCATION=1\nexport ORCA_APP_EXECUTABLE=${JSON.stringify(electronExecutable)}\nexport ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1\n${runCli}\n`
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
  const { content, names } = devCliWrapper({ userDataPath, electronExecutable, cliPath, platform })
  // Why one directory per selection: shared wrappers are rewritten by later runs with other profiles.
  const key = createHash('sha256').update(content).digest('hex').slice(0, 16)
  const dir = path.join(repoRoot, 'out', 'bin', 'replay', key)
  mkdirSync(dir, { recursive: true })
  const wrapperPath = path.join(dir, names[0])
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
