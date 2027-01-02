import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'

export const DEV_CLI_NOT_BUILT_HINT = "orca-dev: CLI not built yet. Run 'pnpm run build:cli' first."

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

export function isRuntimeStartingDevCliCommand(argv) {
  const commandPath = []
  let helpEnabled = false
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--reclaim-stale-lock' || token.startsWith('--reclaim-stale-lock=')) {
      return false
    }
    if (token === '--help') {
      helpEnabled = true
      continue
    }
    if (token.startsWith('--help=')) {
      helpEnabled = token.slice('--help='.length) !== 'false'
      continue
    }
    if (VALUE_FLAGS.has(token)) {
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        i += 1
      }
      continue
    }
    if (token.startsWith('--')) {
      continue
    }
    commandPath.push(token)
  }
  return !helpEnabled && commandPath.length === 1 && RUNTIME_STARTING_COMMANDS.has(commandPath[0])
}

function writeExecutableFileAtomically(filePath, content) {
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o755 })
    chmodSync(tempPath, 0o755)
    renameSync(tempPath, filePath)
  } catch (error) {
    rmSync(tempPath, { force: true })
    throw error
  }
}

function buildPosixDevCliWrapper({ userDataPath, electronExecutable, cliPath, launcherPath }) {
  const cliCommandLine = launcherPath
    ? `export ORCA_CLI_COMMAND=${quotePosixShell(launcherPath)}\n`
    : ''
  return `#!/usr/bin/env bash\nexport ORCA_USER_DATA_PATH=${quotePosixShell(userDataPath)}\nexport ORCA_DEV_CLI_INVOCATION=1\n${cliCommandLine}export ORCA_APP_EXECUTABLE=${quotePosixShell(electronExecutable)}\nexport ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1\nif [ ! -f ${quotePosixShell(cliPath)} ]; then\n  echo ${quotePosixShell(DEV_CLI_NOT_BUILT_HINT)} >&2\n  exit 1\nfi\nexec node ${quotePosixShell(cliPath)} "$@"\n`
}

function refreshStalePosixDevShim(content, launcherPath) {
  const isDevShim =
    /^export ORCA_USER_DATA_PATH=/m.test(content) &&
    (/^export ORCA_DEV_CLI_INVOCATION=1$/m.test(content) ||
      content.includes('ELECTRON_RUN_AS_NODE=1 exec '))
  if (!isDevShim) {
    return null
  }
  const missing = []
  if (!/^export ORCA_DEV_CLI_INVOCATION=1$/m.test(content)) {
    missing.push('export ORCA_DEV_CLI_INVOCATION=1')
  }
  if (!/^export ORCA_CLI_COMMAND=/m.test(content)) {
    missing.push(`export ORCA_CLI_COMMAND=${quotePosixShell(launcherPath)}`)
  }
  if (missing.length === 0) {
    return null
  }
  // Insert right after the shebang/set line so multiline quoted values below are never split.
  const anchor = /^(?:#![^\n]*\n(?:set -euo pipefail\n)?)/.exec(content)
  if (!anchor) {
    return null
  }
  const prefix = anchor[0]
  return `${prefix}${missing.join('\n')}\n${content.slice(prefix.length)}`
}

export function ensurePosixDevCliReplayShim({ repoRoot, userDataPath, electronExecutable }) {
  const shimPath = path.resolve(userDataPath, 'cli', 'bin', 'orca-dev')
  if (!existsSync(shimPath)) {
    mkdirSync(path.dirname(shimPath), { recursive: true })
    const content = buildPosixDevCliWrapper({
      userDataPath,
      electronExecutable,
      cliPath: path.join(repoRoot, 'out', 'cli', 'index.js'),
      launcherPath: shimPath
    })
    writeExecutableFileAtomically(shimPath, content)
    return shimPath
  }
  const refreshed = refreshStalePosixDevShim(readFileSync(shimPath, 'utf8'), shimPath)
  if (refreshed !== null) {
    writeExecutableFileAtomically(shimPath, refreshed)
  }
  return shimPath
}

// cmd.exe decodes UTF-8 batch files in the active OEM code page and requires CRLF after chcp 65001.
const NON_ASCII_PATTERN = /[\u0080-\uffff]/
// Qualify chcp.com to avoid CWD/PATH hijacking (cmd.exe searches CWD before PATH for bare commands).
const WINDOWS_CHCP_EXE = '"%SystemRoot%\\System32\\chcp.com"'

function buildWindowsDevCliWrapper({ userDataPath, electronExecutable, cliPath }) {
  const escapedUserData = escapeWindowsBatchValue(userDataPath)
  const escapedElectron = escapeWindowsBatchValue(electronExecutable)
  const escapedCli = escapeWindowsBatchValue(cliPath)
  const nonAscii = NON_ASCII_PATTERN.test(`${userDataPath}\0${electronExecutable}\0${cliPath}`)
  const restore = `if defined ORCA_CODE_PAGE if not "%ORCA_CODE_PAGE%"=="65001" ${WINDOWS_CHCP_EXE} %ORCA_CODE_PAGE% >nul 2>nul`
  return [
    '@echo off',
    ...(nonAscii
      ? [
          'setlocal DisableDelayedExpansion',
          'set "ERRORLEVEL="',
          'set "ORCA_CODE_PAGE=0"',
          'if defined ORCA_RESTORE_CODE_PAGE set /a "ORCA_CODE_PAGE=ORCA_RESTORE_CODE_PAGE" >nul 2>nul',
          'if %ORCA_CODE_PAGE% leq 0 set "ORCA_CODE_PAGE="',
          'set "ORCA_RESTORE_CODE_PAGE="',
          `if not defined ORCA_CODE_PAGE for /f "tokens=2 delims=:." %%c in ('${WINDOWS_CHCP_EXE} 2^>nul') do set /a ORCA_CODE_PAGE=%%c 2>nul`,
          `if defined ORCA_CODE_PAGE if not "%ORCA_CODE_PAGE%"=="65001" ${WINDOWS_CHCP_EXE} 65001 >nul 2>nul`
        ]
      : []),
    `set "ORCA_USER_DATA_PATH=${escapedUserData}"`,
    'set "ORCA_DEV_CLI_INVOCATION=1"',
    `set "ORCA_APP_EXECUTABLE=${escapedElectron}"`,
    'set "ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1"',
    `if not exist "${escapedCli}" (`,
    `  >&2 echo ${DEV_CLI_NOT_BUILT_HINT}`,
    ...(nonAscii ? [`  ${restore}`] : []),
    '  exit /b 1',
    ')',
    `node "${escapedCli}" %*`,
    ...(nonAscii ? ['set "ORCA_EXIT=%errorlevel%"', restore, 'exit /b %ORCA_EXIT%'] : []),
    ''
  ].join('\r\n')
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
    const cmdContent = buildWindowsDevCliWrapper({ userDataPath, electronExecutable, cliPath })
    // Git Bash skips .cmd files, so without extensionless shims it reaches an installed orca.exe.
    const toForwardSlashes = (value) => value.replaceAll('\\', '/')
    const gitBashContent = buildPosixDevCliWrapper({
      userDataPath: toForwardSlashes(userDataPath),
      electronExecutable: toForwardSlashes(electronExecutable),
      cliPath: toForwardSlashes(cliPath)
    })
    for (const targetDir of targetDirs) {
      for (const commandName of ['orca-dev', 'orca']) {
        writeFileSync(path.join(targetDir, `${commandName}.cmd`), cmdContent, 'utf8')
        writeFileSync(path.join(targetDir, commandName), gitBashContent, 'utf8')
      }
    }
  } else {
    for (const targetDir of targetDirs) {
      const isProfilePinnedDir = targetDir === userDataBinDir
      for (const commandName of ['orca-dev', 'orca']) {
        const wrapperPath = path.resolve(targetDir, commandName)
        const wrapperContent = buildPosixDevCliWrapper({
          userDataPath,
          electronExecutable,
          cliPath,
          // Only `<profile>/cli/bin` shims are permanently pinned to one profile; checkout-local `out/bin`
          // shims are rewritten per run and must not overwrite an inherited profile-pinned ORCA_CLI_COMMAND.
          launcherPath: isProfilePinnedDir ? wrapperPath : undefined
        })
        writeExecutableFileAtomically(wrapperPath, wrapperContent)
      }
    }
  }

  return { binDir, userDataBinDir }
}
