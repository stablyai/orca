import {
  WINDOWS_CLAUDE_BACKGROUND_JOB_GUARD,
  buildPosixClaudeBackgroundJobGuardLines
} from '../../../agent-hooks/installation/scripts/claude-background-job-guard'
import {
  buildPosixAgentHookPostCommand,
  buildPosixHookMetadataCacheLines
} from '../../../agent-hooks/installation/scripts/hook-post-command'
import { buildHookTmuxPaneCapture } from '../../../agent-hooks/installation/scripts/hook-process-capture'
import {
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsCmdPaneEarlyExitLine,
  POSIX_HOOK_STDIN_EXEC
} from '../../../agent-hooks/installation/scripts/hook-stdin-contract'
import { buildWindowsAgentHookPostCommand } from '../../../agent-hooks/installation/commands/windows-agent-hook-post-command'

// Codex sets CODEX_THREAD_ID only for the commands it runs, so a hook that has it comes from a nested
// Codex (e.g. `codex exec`) that inherited the pane key but is not the pane's agent (#70374).
const WINDOWS_NESTED_CODEX_GUARD = 'if not "%CODEX_THREAD_ID%"=="" exit /b 0'
const POSIX_NESTED_CODEX_GUARD = '[ -z "$CODEX_THREAD_ID" ] || exit 0'

export function getManagedScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      buildWindowsCmdPaneEarlyExitLine(),
      WINDOWS_CLAUDE_BACKGROUND_JOB_GUARD,
      WINDOWS_NESTED_CODEX_GUARD,
      buildWindowsAgentHookPostCommand('codex'),
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    // Same bytes as the default reader; keep Codex stdin capture unchanged here (gated separately).
    ...buildPosixHookPayloadCapture('exit', POSIX_HOOK_STDIN_EXEC, { guardPane: false }),
    ...buildHookTmuxPaneCapture(),
    ...buildPosixHookSpoolLines('codex'),
    ...buildPosixClaudeBackgroundJobGuardLines(),
    POSIX_NESTED_CODEX_GUARD,
    ...buildPosixHookMetadataCacheLines(),
    // Reload endpoint state so surviving PTYs keep reporting after restart.
    'load_hook_endpoint() {',
    '  endpoint_path="$1"',
    '  unset ORCA_AGENT_HOOK_TRANSPORT',
    '  case "$endpoint_path" in',
    '    *.cmd)',
    // WSLENV passes endpoint.cmd; parse known assignments because cmd set lines are not POSIX syntax.
    '      endpoint_cr=$(printf "\\r")',
    '      while IFS= read -r endpoint_line || [ -n "$endpoint_line" ]; do',
    '        endpoint_line=${endpoint_line%"$endpoint_cr"}',
    '        case "$endpoint_line" in',
    '          "set ORCA_AGENT_HOOK_PORT="*) ORCA_AGENT_HOOK_PORT=${endpoint_line#*=} ;;',
    '          "set ORCA_AGENT_HOOK_TOKEN="*) ORCA_AGENT_HOOK_TOKEN=${endpoint_line#*=} ;;',
    '          "set ORCA_AGENT_HOOK_ENV="*) ORCA_AGENT_HOOK_ENV=${endpoint_line#*=} ;;',
    '          "set ORCA_AGENT_HOOK_VERSION="*) ORCA_AGENT_HOOK_VERSION=${endpoint_line#*=} ;;',
    '          "set ORCA_AGENT_HOOK_TRANSPORT="*) ORCA_AGENT_HOOK_TRANSPORT=${endpoint_line#*=} ;;',
    '        esac',
    '      done < "$endpoint_path"',
    '      ;;',
    '    *)',
    '      . "$endpoint_path" 2>/dev/null || :',
    '      ;;',
    '  esac',
    '}',
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  load_hook_endpoint "$ORCA_AGENT_HOOK_ENDPOINT"',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    'post_codex_hook() {',
    '  curl_bin="$1"',
    '  connect_timeout="${2:-0.5}"',
    '  max_time="${3:-1.5}"',
    // Send JSON through stdin to keep it off argv and avoid path-encoding IDS alerts.
    ...buildPosixAgentHookPostCommand('codex', {
      curlCommand: '"$curl_bin"',
      indent: '    ',
      cachedMetadata: true,
      windowsCurlFallback: true
    }).map((line) => `  ${line}`),
    '}',
    'is_wsl_runtime() {',
    '  [ -n "$WSL_DISTRO_NAME" ] && return 0',
    '  grep -qiE "microsoft|wsl" /proc/sys/kernel/osrelease /proc/version 2>/dev/null',
    '}',
    'if post_codex_hook curl >/dev/null 2>&1; then',
    '  exit 0',
    'fi',
    'if is_wsl_runtime; then',
    '  windows_curl=$(command -v curl.exe 2>/dev/null || true)',
    '  case "$windows_curl" in /*) ;; *) windows_curl= ;; esac',
    '  if [ -z "$windows_curl" ] || [ ! -f "$windows_curl" ] || [ ! -x "$windows_curl" ]; then',
    '    windows_curl=',
    '    if command -v wslpath >/dev/null 2>&1; then',
    '      windows_system_root=${SystemRoot:-${SYSTEMROOT:-}}',
    '      case "$windows_system_root" in',
    '        [A-Za-z]:\\\\*|[A-Za-z]:/*)',
    '          windows_system_root=${windows_system_root%\\\\}',
    '          windows_system_root=${windows_system_root%/}',
    '          windows_curl=$(wslpath -u "$windows_system_root\\\\System32\\\\curl.exe" 2>/dev/null || true)',
    '          ;;',
    '        *)',
    "          windows_curl=$(wslpath -u 'C:\\Windows\\System32\\curl.exe' 2>/dev/null || true)",
    '          ;;',
    '      esac',
    '    fi',
    '    if [ -z "$windows_curl" ] || [ ! -f "$windows_curl" ] || [ ! -x "$windows_curl" ]; then',
    '      windows_curl=/mnt/c/Windows/System32/curl.exe',
    '    fi',
    '  fi',
    '  if [ -n "$windows_curl" ] && [ -f "$windows_curl" ] && [ -x "$windows_curl" ]; then',
    '    if post_codex_hook "$windows_curl" 3 5 >/dev/null 2>&1; then',
    '      exit 0',
    '    fi',
    '    # post_codex_hook "$windows_curl" 3 5 >/dev/null 2>&1 || true',
    '  fi',
    'fi',
    'spool_hook_event',
    'exit 0',
    ''
  ].join('\n')
}
