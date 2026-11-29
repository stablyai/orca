import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

function escapeWindowsBatchValue(value) {
  // Why: cmd.exe expands %NAME% even inside quotes, so literal path percent signs must be doubled.
  return value.replaceAll('%', '%%')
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

  if (platform === 'win32') {
    const runCli = `node "${escapeWindowsBatchValue(cliPath)}" %*`
    const wrapperContent = `@echo off\r\nset "ORCA_USER_DATA_PATH=${escapeWindowsBatchValue(userDataPath)}"\r\nset "ORCA_DEV_CLI_INVOCATION=1"\r\nset "ORCA_APP_EXECUTABLE=${escapeWindowsBatchValue(electronExecutable)}"\r\nset "ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1"\r\n${runCli}\r\n`
    for (const targetDir of [binDir, userDataBinDir]) {
      for (const commandName of ['orca-dev.cmd', 'orca.cmd']) {
        const wrapperPath = path.join(targetDir, commandName)
        if (targetDir === binDir || replaceOtherCheckouts || !runsOtherCli(wrapperPath, runCli)) {
          writeFileSync(wrapperPath, wrapperContent, 'utf8')
        }
      }
    }
  } else {
    const runCli = `exec node ${JSON.stringify(cliPath)} "$@"`
    const wrapperContent = `#!/usr/bin/env bash\nexport ORCA_USER_DATA_PATH=${JSON.stringify(userDataPath)}\nexport ORCA_DEV_CLI_INVOCATION=1\nexport ORCA_APP_EXECUTABLE=${JSON.stringify(electronExecutable)}\nexport ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1\n${runCli}\n`
    for (const targetDir of [binDir, userDataBinDir]) {
      for (const commandName of ['orca-dev', 'orca']) {
        const wrapperPath = path.join(targetDir, commandName)
        if (targetDir === binDir || replaceOtherCheckouts || !runsOtherCli(wrapperPath, runCli)) {
          writeFileSync(wrapperPath, wrapperContent, 'utf8')
          chmodSync(wrapperPath, 0o755)
        }
      }
    }
  }

  return { binDir, userDataBinDir }
}

// A profile's wrappers belong to the checkout whose app or server runs on it; a missing one has no owner.
function runsOtherCli(wrapperPath, runCli) {
  try {
    return !readFileSync(wrapperPath, 'utf8').includes(runCli)
  } catch {
    return false
  }
}
