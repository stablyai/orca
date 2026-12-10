import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const GLOBAL_VALUE_FLAGS = new Set(['--environment', '--pairing-code'])
const RUNTIME_STARTING_COMMANDS = new Set(['serve', 'open'])
const NON_RUNTIME_SERVE_SUBCOMMANDS = new Set(['restore', 'reset-identity', 'service'])

function escapeWindowsBatchValue(value) {
  // Why: cmd.exe expands %NAME% even inside quotes, so literal path percent signs must be doubled.
  return value.replaceAll('%', '%%')
}

function quotePosixShell(value) {
  // Why: single quotes keep $, backticks, and backslashes literal in bash.
  return `'${value.replaceAll("'", "'\\''")}'`
}

function isSwitchFlagEnabled(token, flag) {
  return (
    token === flag || (token.startsWith(`${flag}=`) && token.slice(flag.length + 1) !== 'false')
  )
}

export function isRuntimeStartingDevCliCommand(argv) {
  let command = null
  let commandIndex = -1
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (
      isSwitchFlagEnabled(token, '--help') ||
      token === '-h' ||
      isSwitchFlagEnabled(token, '--reclaim-stale-lock')
    ) {
      return false
    }
    if (GLOBAL_VALUE_FLAGS.has(token)) {
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        i += 1
      }
      continue
    }
    if (token.startsWith('-')) {
      continue
    }
    if (command === null) {
      command = token
      commandIndex = i
    }
  }
  if (command === null || !RUNTIME_STARTING_COMMANDS.has(command)) {
    return false
  }
  if (command === 'serve' && NON_RUNTIME_SERVE_SUBCOMMANDS.has(argv[commandIndex + 1])) {
    return false
  }
  return true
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
