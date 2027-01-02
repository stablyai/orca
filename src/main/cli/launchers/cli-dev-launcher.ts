import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { DEV_COMMAND_NAME, DEV_LAUNCHER_DIR } from '../installation/cli-install-constants'
import {
  escapeWindowsBatchValue,
  isAbsoluteForPlatform
} from '../command-paths/cli-install-path-format'
import { quotePosixShellDoubleQuotedApostrophe } from '#shared/shell/launch/shell-argument-quoting'
import { INTERNAL_COMPILE_CACHE_SENTINEL } from '#shared/runtime/internal-compile-cache-env'

export async function ensureDevLauncher(args: {
  platform: NodeJS.Platform
  userDataPath: string
  execPath: string
  cliEntryPath: string
  commandName: string
}): Promise<string | null> {
  if (
    !isAbsoluteForPlatform(args.platform, args.execPath) ||
    !isAbsolute(args.cliEntryPath) ||
    !existsSync(args.cliEntryPath)
  ) {
    return null
  }

  const launcherPath = join(
    args.userDataPath,
    ...DEV_LAUNCHER_DIR,
    args.platform === 'win32' ? `${args.commandName}.cmd` : args.commandName
  )
  await mkdir(dirname(launcherPath), { recursive: true })

  // Why: dev builds lack the packaged resources/bin launcher, so generate one in userData to validate the flow.
  const content =
    args.platform === 'win32'
      ? buildWindowsDevLauncher(args.execPath, args.cliEntryPath, args.userDataPath)
      : buildUnixCliLauncher(
          args.execPath,
          args.cliEntryPath,
          args.userDataPath,
          'electron',
          launcherPath
        )
  await writeFile(launcherPath, content, {
    encoding: 'utf8',
    mode: args.platform === 'win32' ? undefined : 0o755
  })
  if (args.commandName === DEV_COMMAND_NAME && args.platform !== 'win32') {
    const aliasPath = join(dirname(launcherPath), 'orca')
    // Why: dev PTYs prepend this dir to PATH, so keep a local `orca` alias with its own pinned ORCA_CLI_COMMAND.
    const aliasContent = buildUnixCliLauncher(
      args.execPath,
      args.cliEntryPath,
      args.userDataPath,
      'electron',
      aliasPath
    )
    await writeFile(aliasPath, aliasContent, {
      encoding: 'utf8',
      mode: 0o755
    })
  }
  return launcherPath
}

export function buildUnixCliLauncher(
  execPathValue: string,
  cliEntryPath: string,
  userDataPath: string,
  runtime: 'electron' | 'node' | 'bun-compiled' | 'bun-aot' = 'electron',
  launcherPath?: string,
  nodeCompileCacheDir?: string
): string {
  if (runtime === 'bun-aot') {
    return `#!/usr/bin/env sh
set -eu
export ORCA_USER_DATA_PATH=${quotePosixShellDoubleQuotedApostrophe(userDataPath)}
unset BUN_BE_BUN BUN_OPTIONS NODE_OPTIONS NODE_REPL_EXTERNAL_MODULE ELECTRON_RUN_AS_NODE
exec ${quotePosixShellDoubleQuotedApostrophe(execPathValue)} --orca-internal-child cli "$@"
`
  }
  if (runtime === 'node' || runtime === 'bun-compiled') {
    const bunModeLine = runtime === 'bun-compiled' ? '\nexport BUN_BE_BUN=1' : ''
    // Prevent BUN_BE_BUN interpreter mode from autoloading cwd bunfig.toml preloads or .env files.
    const bunSecurityFlags = runtime === 'bun-compiled' ? ' --config=/dev/null --no-env-file' : ''
    const cacheDir = quotePosixShellDoubleQuotedApostrophe(nodeCompileCacheDir ?? '')
    // The CLI clears a cache marked internal, so an operator's own cache must stay unmarked.
    // Node would recreate a deleted folder with the user's umask, which the server then refuses.
    const compileCacheLines =
      runtime === 'node' && nodeCompileCacheDir
        ? `
if [ -z "\${NODE_COMPILE_CACHE:-}" ] && [ -d ${cacheDir} ]; then
  export NODE_COMPILE_CACHE=${cacheDir}
  export ${INTERNAL_COMPILE_CACHE_SENTINEL}=1
fi`
        : ''
    return `#!/usr/bin/env sh
set -eu
export ORCA_USER_DATA_PATH=${quotePosixShellDoubleQuotedApostrophe(userDataPath)}${bunModeLine}${compileCacheLines}
unset BUN_OPTIONS NODE_OPTIONS NODE_REPL_EXTERNAL_MODULE ELECTRON_RUN_AS_NODE
exec ${quotePosixShellDoubleQuotedApostrophe(execPathValue)}${bunSecurityFlags} ${quotePosixShellDoubleQuotedApostrophe(cliEntryPath)} "$@"
`
  }
  const cliCommandLine = launcherPath
    ? `\nexport ORCA_CLI_COMMAND=${quotePosixShellDoubleQuotedApostrophe(launcherPath)}`
    : ''
  return `#!/usr/bin/env bash
set -euo pipefail
ELECTRON=${quotePosixShellDoubleQuotedApostrophe(execPathValue)}
CLI=${quotePosixShellDoubleQuotedApostrophe(cliEntryPath)}
export ORCA_USER_DATA_PATH=${quotePosixShellDoubleQuotedApostrophe(userDataPath)}
export ORCA_DEV_CLI_INVOCATION=1${cliCommandLine}
if [ -z "\${ORCA_APP_EXECUTABLE:-}" ]; then
  export ORCA_APP_EXECUTABLE="$ELECTRON"
  export ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1
fi
export ORCA_NODE_OPTIONS="\${NODE_OPTIONS-}"
export ORCA_NODE_REPL_EXTERNAL_MODULE="\${NODE_REPL_EXTERNAL_MODULE-}"
unset NODE_OPTIONS
unset NODE_REPL_EXTERNAL_MODULE
ELECTRON_RUN_AS_NODE=1 exec "$ELECTRON" "$CLI" "$@"
`
}

// cmd.exe decodes UTF-8 batch files in the active OEM code page and requires CRLF after chcp 65001.
const NON_ASCII_PATTERN = /[\u0080-\uffff]/
const WINDOWS_BATCH_TARGET_PATTERN = /\.(?:cmd|bat)$/i
// Qualify chcp.com to avoid CWD/PATH hijacking (cmd.exe searches CWD before PATH for bare commands).
const WINDOWS_CHCP_EXE = '"%SystemRoot%\\System32\\chcp.com"'

function windowsSanitizeInheritedCodePageLines(): string[] {
  return [
    'set "ORCA_CODE_PAGE=0"',
    'if defined ORCA_RESTORE_CODE_PAGE set /a "ORCA_CODE_PAGE=ORCA_RESTORE_CODE_PAGE" >nul 2>nul',
    'if %ORCA_CODE_PAGE% leq 0 set "ORCA_CODE_PAGE="'
  ]
}

function windowsSwitchToUtf8Lines(preserveInherited: boolean): string[] {
  const readPrefix = preserveInherited ? 'if not defined ORCA_CODE_PAGE ' : ''
  return [
    ...(preserveInherited ? windowsSanitizeInheritedCodePageLines() : ['set "ORCA_CODE_PAGE="']),
    `${readPrefix}for /f "tokens=2 delims=:." %%c in ('${WINDOWS_CHCP_EXE} 2^>nul') do set /a ORCA_CODE_PAGE=%%c 2>nul`,
    `if defined ORCA_CODE_PAGE if not "%ORCA_CODE_PAGE%"=="65001" ${WINDOWS_CHCP_EXE} 65001 >nul 2>nul`
  ]
}

function windowsRestoreCodePageExitLines(): string[] {
  return [
    'set "ORCA_EXIT=%errorlevel%"',
    `if defined ORCA_CODE_PAGE if not "%ORCA_CODE_PAGE%"=="65001" ${WINDOWS_CHCP_EXE} %ORCA_CODE_PAGE% >nul 2>nul`,
    'exit /b %ORCA_EXIT%'
  ]
}

export function buildWindowsDevLauncher(
  execPathValue: string,
  cliEntryPath: string,
  userDataPath: string
): string {
  const escapedElectron = escapeWindowsBatchValue(execPathValue)
  const escapedCli = escapeWindowsBatchValue(cliEntryPath)
  const escapedUserData = escapeWindowsBatchValue(userDataPath)
  const nonAscii = NON_ASCII_PATTERN.test(`${execPathValue}\0${cliEntryPath}\0${userDataPath}`)
  return [
    '@echo off',
    'setlocal DisableDelayedExpansion',
    'set "ERRORLEVEL="',
    ...(nonAscii ? windowsSwitchToUtf8Lines(true) : windowsSanitizeInheritedCodePageLines()),
    'set "ORCA_RESTORE_CODE_PAGE="',
    `set "ELECTRON=${escapedElectron}"`,
    `set "CLI=${escapedCli}"`,
    `set "ORCA_USER_DATA_PATH=${escapedUserData}"`,
    'setlocal EnableDelayedExpansion',
    'if not defined ORCA_APP_EXECUTABLE (',
    '  set "ORCA_APP_EXECUTABLE=!ELECTRON!"',
    '  set "ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1"',
    ')',
    'set "ORCA_NODE_OPTIONS=!NODE_OPTIONS!"',
    'set "ORCA_NODE_REPL_EXTERNAL_MODULE=!NODE_REPL_EXTERNAL_MODULE!"',
    'setlocal DisableDelayedExpansion',
    'set NODE_OPTIONS=',
    'set NODE_REPL_EXTERNAL_MODULE=',
    'set ELECTRON_RUN_AS_NODE=1',
    '"%ELECTRON%" "%CLI%" %*',
    ...windowsRestoreCodePageExitLines(),
    ''
  ].join('\r\n')
}

function buildPlainWindowsForwarder(launcherPath: string): string {
  return `@echo off
setlocal DisableDelayedExpansion
set "ORCA_LAUNCHER=${escapeWindowsBatchValue(launcherPath)}"
"%ORCA_LAUNCHER%" %*
`
}

export function buildWindowsForwarder(launcherPath: string): string {
  if (!NON_ASCII_PATTERN.test(launcherPath)) {
    return buildPlainWindowsForwarder(launcherPath)
  }
  const escapedLauncher = escapeWindowsBatchValue(launcherPath)
  const forwardsToBatch = WINDOWS_BATCH_TARGET_PATTERN.test(launcherPath)
  return [
    '@echo off',
    'setlocal DisableDelayedExpansion',
    'set "ERRORLEVEL="',
    ...windowsSwitchToUtf8Lines(forwardsToBatch),
    ...(forwardsToBatch ? ['set "ORCA_RESTORE_CODE_PAGE=%ORCA_CODE_PAGE%"'] : []),
    `set "ORCA_LAUNCHER=${escapedLauncher}"`,
    '"%ORCA_LAUNCHER%" %*',
    ...windowsRestoreCodePageExitLines(),
    ''
  ].join('\r\n')
}

/** The text Orca wrote before UTF-8 support; ASCII launchers still use it, so they never match. */
export function isOlderWindowsForwarder(content: Buffer, launcherPath: string): boolean {
  const plainForwarder = buildPlainWindowsForwarder(launcherPath)
  return (
    plainForwarder !== buildWindowsForwarder(launcherPath) &&
    content.equals(Buffer.from(plainForwarder, 'utf8'))
  )
}

export function extractManagedUnixLauncherTarget(content: string): string | null {
  if (
    !content.includes('ELECTRON_RUN_AS_NODE=1') ||
    !content.includes('ORCA_NODE_OPTIONS') ||
    !content.includes('NODE_REPL_EXTERNAL_MODULE')
  ) {
    return null
  }

  const cliPath = extractShellAssignment(content, 'CLI')
  if (!cliPath) {
    return null
  }

  // Why: only Orca's compiled CLI entrypoints count as managed; arbitrary Electron-launching scripts stay conflicts.
  return /(?:^|[/\\])(?:out|app\.asar\.unpacked[/\\]out)[/\\]cli[/\\]index\.js$/.test(cliPath)
    ? cliPath
    : null
}

export function extractShellAssignment(content: string, name: string): string | null {
  const match = new RegExp(`^${name}=('([^']*)'|"([^"]*)"|([^\\n]+))$`, 'm').exec(content)
  if (!match) {
    return null
  }
  return (match[2] ?? match[3] ?? match[4] ?? '').trim()
}
