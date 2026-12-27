import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { DEV_COMMAND_NAME, DEV_LAUNCHER_DIR } from '../installation/cli-install-constants'
import {
  escapeWindowsBatchValue,
  isAbsoluteForPlatform
} from '../command-paths/cli-install-path-format'
import { quotePosixShellDoubleQuotedApostrophe } from '../../../shared/shell/launch/shell-argument-quoting'
import { INTERNAL_COMPILE_CACHE_SENTINEL } from '../../../shared/runtime/internal-compile-cache-env'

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

export function buildWindowsDevLauncher(
  execPathValue: string,
  cliEntryPath: string,
  userDataPath: string
): string {
  return `@echo off
setlocal DisableDelayedExpansion
set "ELECTRON=${escapeWindowsBatchValue(execPathValue)}"
set "CLI=${escapeWindowsBatchValue(cliEntryPath)}"
set "ORCA_USER_DATA_PATH=${escapeWindowsBatchValue(userDataPath)}"
setlocal EnableDelayedExpansion
if not defined ORCA_APP_EXECUTABLE (
  set "ORCA_APP_EXECUTABLE=!ELECTRON!"
  set "ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT=1"
)
set "ORCA_NODE_OPTIONS=!NODE_OPTIONS!"
set "ORCA_NODE_REPL_EXTERNAL_MODULE=!NODE_REPL_EXTERNAL_MODULE!"
setlocal DisableDelayedExpansion
set NODE_OPTIONS=
set NODE_REPL_EXTERNAL_MODULE=
set ELECTRON_RUN_AS_NODE=1
"%ELECTRON%" "%CLI%" %*
`
}

export function buildWindowsForwarder(launcherPath: string): string {
  return `@echo off
setlocal DisableDelayedExpansion
set "ORCA_LAUNCHER=${escapeWindowsBatchValue(launcherPath)}"
"%ORCA_LAUNCHER%" %*
`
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

function unquotePosixSingleQuoted(raw: string): string | null {
  let out = ''
  let i = 0
  while (i < raw.length) {
    if (raw[i] === "'") {
      const close = raw.indexOf("'", i + 1)
      if (close === -1) {
        return null
      }
      out += raw.slice(i + 1, close)
      i = close + 1
    } else if (raw.startsWith('"\'"', i)) {
      out += "'"
      i += 3
    } else if (raw.startsWith("\\'", i)) {
      out += "'"
      i += 2
    } else {
      return null
    }
  }
  return out
}

export function extractShellAssignment(content: string, name: string): string | null {
  const match = new RegExp(`^${name}=([^\\r\\n]+)$`, 'm').exec(content)
  if (!match) {
    return null
  }
  const raw = match[1]!.trim()
  if (raw.startsWith("'")) {
    const unquoted = unquotePosixSingleQuoted(raw)
    if (unquoted !== null) {
      return unquoted.trim()
    }
  }
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    return raw.slice(1, -1).trim()
  }
  return raw
}
