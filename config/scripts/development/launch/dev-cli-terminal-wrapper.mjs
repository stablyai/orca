import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const MISSING_CLI_HINT =
  "orca: dev CLI is not built yet. Run 'pnpm run build:cli' from this checkout and retry."

function escapeWindowsBatchValue(value) {
  // Why: cmd.exe expands %NAME% even inside quotes, so literal path percent signs must be doubled.
  return value.replaceAll('%', '%%')
}

function quoteShellValue(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

function buildPosixCliWrapper(cliPath, userDataPath, electronExecutable, normalizeSeparators) {
  // Why: Git Bash on Windows needs forward slashes for drive paths in test -f and node arguments,
  // while POSIX shells must preserve literal backslashes in directory names.
  const formatValue = normalizeSeparators
    ? (value) => value.replaceAll('\\', '/')
    : (value) => value
  return [
    '#!/usr/bin/env bash',
    `export ORCA_USER_DATA_PATH=${quoteShellValue(formatValue(userDataPath))}`,
    'export ORCA_DEV_CLI_INVOCATION=1',
    `export ORCA_APP_EXECUTABLE=${quoteShellValue(formatValue(electronExecutable))}`,
    'export ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1',
    `if [ ! -f ${quoteShellValue(formatValue(cliPath))} ]; then`,
    `  echo ${quoteShellValue(MISSING_CLI_HINT)} >&2`,
    '  exit 1',
    'fi',
    `exec node ${quoteShellValue(formatValue(cliPath))} "$@"`,
    ''
  ].join('\n')
}

export function prepareDevCliTerminalWrappers({
  repoRoot,
  userDataPath,
  electronExecutable,
  platform = process.platform
}) {
  const binDir = path.join(repoRoot, 'out', 'bin')
  const userDataBinDir = path.join(userDataPath, 'cli', 'bin')
  const cliPath = path.join(repoRoot, 'out', 'cli', 'index.js')
  mkdirSync(binDir, { recursive: true })
  mkdirSync(userDataBinDir, { recursive: true })

  const posixWrapper = buildPosixCliWrapper(
    cliPath,
    userDataPath,
    electronExecutable,
    platform === 'win32'
  )
  for (const targetDir of [binDir, userDataBinDir]) {
    for (const commandName of ['orca-dev', 'orca']) {
      const wrapperPath = path.join(targetDir, commandName)
      writeFileSync(wrapperPath, posixWrapper, 'utf8')
      chmodSync(wrapperPath, 0o755)
    }
  }

  if (platform === 'win32') {
    const escapedCliPath = escapeWindowsBatchValue(cliPath)
    const wrapperContent = [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      `set "ORCA_USER_DATA_PATH=${escapeWindowsBatchValue(userDataPath)}"`,
      'set "ORCA_DEV_CLI_INVOCATION=1"',
      `set "ORCA_APP_EXECUTABLE=${escapeWindowsBatchValue(electronExecutable)}"`,
      'set "ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1"',
      `if exist "${escapedCliPath}" goto :run_cli`,
      `echo ${MISSING_CLI_HINT} 1>&2`,
      'exit /b 1',
      ':run_cli',
      `node "${escapedCliPath}" %*`,
      ''
    ].join('\r\n')
    for (const targetDir of [binDir, userDataBinDir]) {
      for (const commandName of ['orca-dev.cmd', 'orca.cmd']) {
        writeFileSync(path.join(targetDir, commandName), wrapperContent, 'utf8')
      }
    }
  }

  return { binDir, userDataBinDir }
}
