import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const VALUE_FLAGS = new Set([
  '--environment',
  '--pairing-code',
  '--port',
  '--bind',
  '--pairing-address',
  '--project-root',
  '--data-root',
  '--command'
])
const RUNTIME_STARTING_COMMANDS = new Set(['serve', 'open'])

function escapeWindowsBatchValue(value) {
  // Why: cmd.exe expands %NAME% even inside quotes, so literal path percent signs must be doubled.
  return value.replaceAll('%', '%%')
}

function quotePosixShell(value) {
  // Why: single quotes keep $, backticks, and backslashes literal in bash.
  return `'${value.replaceAll("'", "'\\''")}'`
}

function parseSwitchFlag(token, flag) {
  if (token === flag) {
    return true
  }
  if (token.startsWith(`${flag}=`)) {
    return token.slice(flag.length + 1) !== 'false'
  }
  return null
}

export function isRuntimeStartingDevCliCommand(argv) {
  const commandPath = []
  let helpEnabled = false
  let reclaimStaleLock = false
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '-h') {
      helpEnabled = true
      continue
    }
    const helpFlag = parseSwitchFlag(token, '--help')
    if (helpFlag !== null) {
      helpEnabled = helpFlag
      continue
    }
    const reclaimFlag = parseSwitchFlag(token, '--reclaim-stale-lock')
    if (reclaimFlag !== null) {
      reclaimStaleLock = reclaimFlag
      continue
    }
    if (VALUE_FLAGS.has(token)) {
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        i += 1
      }
      continue
    }
    if (token.startsWith('-')) {
      continue
    }
    commandPath.push(token)
  }
  return (
    !helpEnabled &&
    !reclaimStaleLock &&
    commandPath.length === 1 &&
    RUNTIME_STARTING_COMMANDS.has(commandPath[0])
  )
}

export function prepareDevCliTerminalWrappers({
  repoRoot,
  userDataPath,
  electronExecutable,
  platform = process.platform,
  writeUserDataBin = true
}) {
  const binDir = path.join(repoRoot, 'out', 'bin')
  const userDataBinDir = path.join(userDataPath, 'cli', 'bin')
  const cliPath = path.join(repoRoot, 'out', 'cli', 'index.js')
  const targetDirs = writeUserDataBin ? [binDir, userDataBinDir] : [binDir]
  for (const targetDir of targetDirs) {
    mkdirSync(targetDir, { recursive: true })
  }

  if (platform === 'win32') {
    const wrapperContent = `@echo off\r\nset "ORCA_USER_DATA_PATH=${escapeWindowsBatchValue(userDataPath)}"\r\nset "ORCA_DEV_CLI_INVOCATION=1"\r\nset "ORCA_APP_EXECUTABLE=${escapeWindowsBatchValue(electronExecutable)}"\r\nset "ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1"\r\nnode "${escapeWindowsBatchValue(cliPath)}" %*\r\n`
    for (const targetDir of targetDirs) {
      for (const commandName of ['orca-dev.cmd', 'orca.cmd']) {
        writeFileSync(path.join(targetDir, commandName), wrapperContent, 'utf8')
      }
    }
  } else {
    const wrapperContent = `#!/usr/bin/env bash\nexport ORCA_USER_DATA_PATH=${quotePosixShell(userDataPath)}\nexport ORCA_DEV_CLI_INVOCATION=1\nexport ORCA_APP_EXECUTABLE=${quotePosixShell(electronExecutable)}\nexport ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1\nexec node ${quotePosixShell(cliPath)} "$@"\n`
    for (const targetDir of targetDirs) {
      for (const commandName of ['orca-dev', 'orca']) {
        const wrapperPath = path.join(targetDir, commandName)
        writeFileSync(wrapperPath, wrapperContent, 'utf8')
        chmodSync(wrapperPath, 0o755)
      }
    }
  }

  return { binDir, userDataBinDir }
}
