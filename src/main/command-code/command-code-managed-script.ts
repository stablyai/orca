import { posixCurlCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import { ORCA_AGENT_HOOKS_DISABLED_ENV } from '../../shared/agent-hook-listener/transport/agent-hook-suppression-env'
import { buildPosixScrubSafeEnvRestoreLines } from '../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { buildWindowsAgentHookPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import {
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsHookEnvironmentGuardLines
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import {
  DEV_SHARED_PROFILE_DIRECTORY_NAME,
  DEV_WORKTREE_PROFILES_DIRECTORY_NAME,
  PRODUCT_NAME
} from '../../shared/app-lifecycle/identity/product-identity'

export type CommandCodeManagedScriptTarget = 'local' | 'posix'

export function buildCommandCodeManagedScript(
  target: CommandCodeManagedScriptTarget = 'local'
): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal',
      `if "%${ORCA_AGENT_HOOKS_DISABLED_ENV}%"=="1" exit /b 0`,
      'if "%ORCA_AGENT_HOOK_PORT%"=="" if defined ORCA_AGENT_HOOK_ENDPOINT if exist "%ORCA_AGENT_HOOK_ENDPOINT%" call "%ORCA_AGENT_HOOK_ENDPOINT%" 2>nul',
      'if "%ORCA_AGENT_HOOK_TOKEN%"=="" if not "%ORCA_AGENT_HOOK_PORT%"=="" call :sourceEndpointByPort',
      ...buildWindowsHookEnvironmentGuardLines(),
      buildWindowsAgentHookPostCommand('command-code'),
      'exit /b 0',
      ':sourceEndpointByPort',
      'if not defined APPDATA exit /b 0',
      `if exist "%APPDATA%\\${DEV_SHARED_PROFILE_DIRECTORY_NAME}\\agent-hooks" for /r "%APPDATA%\\${DEV_SHARED_PROFILE_DIRECTORY_NAME}\\agent-hooks" %%F in (endpoint.cmd) do call :maybeSourceEndpoint "%%~fF"`,
      // Per-worktree `pnpm dev` profiles live one level down; FOR /R cannot take a FOR variable as its root.
      `if "%ORCA_AGENT_HOOK_TOKEN%"=="" if exist "%APPDATA%\\${DEV_WORKTREE_PROFILES_DIRECTORY_NAME}" for /d %%P in ("%APPDATA%\\${DEV_WORKTREE_PROFILES_DIRECTORY_NAME}\\*") do call :scanEndpointDir "%%~fP\\agent-hooks"`,
      `if "%ORCA_AGENT_HOOK_TOKEN%"=="" if exist "%APPDATA%\\${PRODUCT_NAME}\\agent-hooks" for /r "%APPDATA%\\${PRODUCT_NAME}\\agent-hooks" %%F in (endpoint.cmd) do call :maybeSourceEndpoint "%%~fF"`,
      'exit /b 0',
      ':scanEndpointDir',
      'if not "%ORCA_AGENT_HOOK_TOKEN%"=="" exit /b 0',
      'if exist "%~1" for /r "%~1" %%F in (endpoint.cmd) do call :maybeSourceEndpoint "%%~fF"',
      'exit /b 0',
      ':maybeSourceEndpoint',
      'if not "%ORCA_AGENT_HOOK_TOKEN%"=="" exit /b 0',
      'for /f "tokens=2 delims==" %%P in (\'findstr /b /c:"set ORCA_AGENT_HOOK_PORT=" "%~1" 2^>nul\') do if "%%P"=="%ORCA_AGENT_HOOK_PORT%" call "%~1" 2>nul',
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    // Command Code strips TOKEN-named variables from hook env; pane identity survives.
    ...buildPosixScrubSafeEnvRestoreLines(),
    ...buildPosixHookPayloadCapture(),
    `if [ "\${${ORCA_AGENT_HOOKS_DISABLED_ENV}:-}" = 1 ]; then exit 0; fi`,
    ...buildPosixHookSpoolLines('command-code'),
    '__orca_read_ancestor_var() {',
    '  __orca_name="$1"',
    '  __orca_pid="${PPID:-}"',
    '  while [ -n "$__orca_pid" ] && [ "$__orca_pid" != "0" ] && [ "$__orca_pid" != "1" ]; do',
    '    __orca_env=""',
    '    if [ -r "/proc/$__orca_pid/environ" ]; then',
    '      __orca_env=$(tr "\\000" "\\n" < "/proc/$__orca_pid/environ" 2>/dev/null)',
    '    fi',
    '    if [ -z "$__orca_env" ]; then',
    '      __orca_env=$(ps eww -p "$__orca_pid" -o command= 2>/dev/null | tr " " "\\n")',
    '    fi',
    // A scrubbed hook may recover identity, but must never cross a background launch.
    `    if printf '%s\\n' "$__orca_env" | grep -qx '${ORCA_AGENT_HOOKS_DISABLED_ENV}=1'; then return 1; fi`,
    '    __orca_value=$(printf "%s\\n" "$__orca_env" | sed -n "s/^${__orca_name}=//p" | head -n 1)',
    '    if [ -n "$__orca_value" ]; then',
    '      printf "%s\\n" "$__orca_value"',
    '      return 0',
    '    fi',
    '    __orca_pid=$(ps -o ppid= -p "$__orca_pid" 2>/dev/null | tr -d " ")',
    '  done',
    '  return 1',
    '}',
    '__orca_fill_token_from_ancestor() {',
    '  __orca_value=$(__orca_read_ancestor_var ORCA_AGENT_HOOK_TOKEN) || return 0',
    '  [ -n "$__orca_value" ] && export "ORCA_AGENT_HOOK_TOKEN=$__orca_value"',
    '}',
    '__orca_endpoint_value() {',
    '  __orca_endpoint_name="$1"',
    '  __orca_endpoint_path="$2"',
    '  sed -n "s/^${__orca_endpoint_name}=//p" "$__orca_endpoint_path" 2>/dev/null | head -n 1',
    '}',
    '__orca_fill_from_endpoint_file() {',
    '  __orca_endpoint_path="$1"',
    '  [ -r "$__orca_endpoint_path" ] || return 0',
    '  __orca_endpoint_port=$(__orca_endpoint_value ORCA_AGENT_HOOK_PORT "$__orca_endpoint_path")',
    '  if [ -n "${ORCA_AGENT_HOOK_PORT:-}" ] && [ -n "$__orca_endpoint_port" ] && [ "$__orca_endpoint_port" != "$ORCA_AGENT_HOOK_PORT" ]; then',
    '    return 0',
    '  fi',
    '  for __orca_endpoint_name in ORCA_AGENT_HOOK_PORT ORCA_AGENT_HOOK_TOKEN ORCA_AGENT_HOOK_ENV ORCA_AGENT_HOOK_VERSION; do',
    '    eval "__orca_current=\\${$__orca_endpoint_name:-}"',
    '    [ -z "$__orca_current" ] || continue',
    '    __orca_endpoint_value=$(__orca_endpoint_value "$__orca_endpoint_name" "$__orca_endpoint_path")',
    '    [ -n "$__orca_endpoint_value" ] && export "$__orca_endpoint_name=$__orca_endpoint_value"',
    '  done',
    '}',
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  __orca_fill_from_endpoint_file "$ORCA_AGENT_HOOK_ENDPOINT"',
    'fi',
    '# Recover stripped token metadata by matching the preserved loopback port.',
    'if [ -z "$ORCA_AGENT_HOOK_TOKEN" ] && [ -n "$ORCA_AGENT_HOOK_PORT" ]; then',
    '  for endpoint in \\',
    `    "$HOME/Library/Application Support/${DEV_SHARED_PROFILE_DIRECTORY_NAME}/agent-hooks"/*/endpoint.env \\`,
    `    "$HOME/Library/Application Support/${DEV_SHARED_PROFILE_DIRECTORY_NAME}/agent-hooks/endpoint.env" \\`,
    `    "\${XDG_CONFIG_HOME:-$HOME/.config}/${DEV_SHARED_PROFILE_DIRECTORY_NAME}/agent-hooks"/*/endpoint.env \\`,
    `    "\${XDG_CONFIG_HOME:-$HOME/.config}/${DEV_SHARED_PROFILE_DIRECTORY_NAME}/agent-hooks/endpoint.env" \\`,
    `    "$HOME/Library/Application Support/${DEV_WORKTREE_PROFILES_DIRECTORY_NAME}"/*/agent-hooks/*/endpoint.env \\`,
    `    "\${XDG_CONFIG_HOME:-$HOME/.config}/${DEV_WORKTREE_PROFILES_DIRECTORY_NAME}"/*/agent-hooks/*/endpoint.env \\`,
    `    "$HOME/Library/Application Support/${PRODUCT_NAME}/agent-hooks/endpoint.env" \\`,
    `    "\${XDG_CONFIG_HOME:-$HOME/.config}/${PRODUCT_NAME}/agent-hooks/endpoint.env"; do`,
    '    [ -r "$endpoint" ] || continue',
    '    endpoint_port=$(sed -n "s/^ORCA_AGENT_HOOK_PORT=//p" "$endpoint" | head -n 1)',
    '    if [ "$endpoint_port" = "$ORCA_AGENT_HOOK_PORT" ]; then',
    '      __orca_fill_from_endpoint_file "$endpoint"',
    '      break',
    '    fi',
    '  done',
    'fi',
    // Last resort for hosts without an endpoint file: read only the token from the parent TUI.
    'if [ -z "$ORCA_AGENT_HOOK_TOKEN" ] && [ -n "$ORCA_PANE_KEY" ] && [ -n "$ORCA_AGENT_HOOK_PORT" ]; then',
    '  __orca_fill_token_from_ancestor',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    // Bound stalled posts and pipe large payloads through stdin to avoid EDR command-line false positives.
    '[ "${KAIRO_AGENT_HOOK:-}" = 1 ] || exit 0',
    `printf '%s' "$payload" | ${posixCurlCommand()} -sS -X POST "http://127.0.0.1:\${ORCA_AGENT_HOOK_PORT}/hook/command-code" \\`,
    '  --connect-timeout 0.5 --max-time 1.5 \\',
    '  -H "Content-Type: application/x-www-form-urlencoded" \\',
    '  -H "X-Orca-Agent-Hook-Token: ${ORCA_AGENT_HOOK_TOKEN}" \\',
    '  --data-urlencode "paneKey=${ORCA_PANE_KEY}" \\',
    '  --data-urlencode "tabId=${ORCA_TAB_ID}" \\',
    '  --data-urlencode "launchToken=${ORCA_AGENT_LAUNCH_TOKEN}" \\',
    '  --data-urlencode "worktreeId=${ORCA_WORKTREE_ID}" \\',
    '  --data-urlencode "env=${ORCA_AGENT_HOOK_ENV}" \\',
    '  --data-urlencode "version=${ORCA_AGENT_HOOK_VERSION}" \\',
    '  --data-urlencode "payload@-" >/dev/null 2>&1 || spool_hook_event',
    'exit 0',
    ''
  ].join('\n')
}
