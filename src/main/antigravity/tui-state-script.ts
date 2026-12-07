import { ANTIGRAVITY_TUI_CONVERSATION_EVENT } from '../../shared/agent-hook-listener/providers/antigravity/antigravity-event-rules'
import { AGENT_HOOK_METADATA_CACHE_DIR } from '../../shared/agent-hook-listener/transport/agent-hook-spool'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from '../agent-hooks/installation/commands/windows-native-hook-executable'
import { buildPosixFormHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import { buildHookProcessCapture } from '../agent-hooks/installation/scripts/hook-process-capture'
import {
  buildWindowsHookEnvironmentGuardLines,
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND
} from '../agent-hooks/installation/scripts/hook-stdin-contract'

// Matches ANTIGRAVITY_HANDLED_EXIT_CODE in native/windows-agent-hook/src/main.rs.
const ANTIGRAVITY_NATIVE_HANDLED_EXIT_CODE = 17

// Report idle TUI conversation switches (/resume, /clear) without emitting stdout so agy leaves
// the terminal window title and default status line untouched.
export function getAntigravityTuiStateScript(
  target: 'local' | 'posix' = 'local',
  windowsRuntimePath = process.execPath
): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      'if "%ORCA_PANE_KEY%"=="" exit /b 0',
      `set "ORCA_ANTIGRAVITY_EVENT=${ANTIGRAVITY_TUI_CONVERSATION_EVENT}"`,
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      ...buildWindowsHookEnvironmentGuardLines(),
      `if exist "%~dp0${WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME}" (`,
      `  "%~dp0${WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME}" antigravity >nul 2>nul`,
      `  if errorlevel ${ANTIGRAVITY_NATIVE_HANDLED_EXIT_CODE} if not errorlevel ${ANTIGRAVITY_NATIVE_HANDLED_EXIT_CODE + 1} exit /b 0`,
      '  if not errorlevel 0 exit /b 0',
      ')',
      'set "ELECTRON_RUN_AS_NODE=1"',
      'set "BUN_BE_BUN=1"',
      'set "BUN_OPTIONS="',
      `if not defined ORCA_AGENT_HOOK_NODE set "ORCA_AGENT_HOOK_NODE=${windowsRuntimePath.replaceAll('%', '%%')}"`,
      'pushd "%~dp0" >nul 2>nul || exit /b 0',
      '"%ORCA_AGENT_HOOK_NODE%" "%~dp0antigravity-hook-post.cjs" >nul 2>nul',
      'popd >nul 2>nul',
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    '[ -n "${ORCA_PANE_KEY:-}" ] || exit 0',
    'payload=',
    'while IFS= read -r orca_line || [ -n "$orca_line" ]; do',
    '  payload="${payload}${orca_line}"',
    '  [ "${#payload}" -le 65536 ] || exit 0',
    'done',
    'case "$payload" in *\'"agent_state":"idle"\'*|*\'"agent_state": "idle"\'*) ;; *) exit 0 ;; esac',
    'orca_conv_id=',
    'case "$payload" in',
    '  *\'"conversation_id":"\'*) orca_conv_id=${payload#*\'"conversation_id":"\'} ; orca_conv_id=${orca_conv_id%%\'"\'*} ;;',
    '  *\'"conversation_id": "\'*) orca_conv_id=${payload#*\'"conversation_id": "\'} ; orca_conv_id=${orca_conv_id%%\'"\'*} ;;',
    'esac',
    'case "$orca_conv_id" in',
    '  [0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]-[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]-[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]-[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]-[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]) ;;',
    '  *) exit 0 ;;',
    'esac',
    '[ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ] && . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    '[ -n "$ORCA_AGENT_HOOK_PORT" ] && [ -n "$ORCA_AGENT_HOOK_TOKEN" ] || exit 0',
    // Deduplicate idle ticks in Orca's user-private endpoint cache dir; never write to shared /tmp.
    'orca_stamp_file=',
    'orca_stamp_val="${ORCA_AGENT_HOOK_PORT}:${ORCA_HOOK_AGENT_PID:-}:${orca_conv_id}"',
    'if [ -r "${ORCA_AGENT_HOOK_ENDPOINT:-}" ]; then',
    '  orca_stamp_id=$ORCA_PANE_KEY',
    '  while :; do case "$orca_stamp_id" in *[/:]*) orca_stamp_id="${orca_stamp_id%%[/:]*}_${orca_stamp_id#*[/:]}" ;; *) break ;; esac; done',
    '  case "$orca_stamp_id" in',
    "    ''|*[!A-Za-z0-9._-]*) ;;",
    '    *)',
    `      orca_stamp_dir="\${ORCA_AGENT_HOOK_ENDPOINT%/*}/${AGENT_HOOK_METADATA_CACHE_DIR}"`,
    '      orca_stamp_file="${orca_stamp_dir}/agy-conv-${orca_stamp_id}"',
    '      orca_stamp_prev=',
    '      [ -r "$orca_stamp_file" ] && IFS= read -r orca_stamp_prev <"$orca_stamp_file" 2>/dev/null || :',
    '      [ "$orca_stamp_prev" = "$orca_stamp_val" ] && exit 0',
    '      ;;',
    '  esac',
    'fi',
    ...buildHookProcessCapture(),
    `ORCA_ANTIGRAVITY_EVENT=${ANTIGRAVITY_TUI_CONVERSATION_EVENT}`,
    'payload="{\\"conversation_id\\":\\"${orca_conv_id}\\",\\"agent_state\\":\\"idle\\"}"',
    // Never spool TUI conversation snapshots: stale replays must not overwrite newer sessions.
    ...buildPosixFormHookPostCommand({
      pathname: '/hook/antigravity',
      includeLaunchToken: true,
      dataUrlencodeFields: [
        'paneKey=${ORCA_PANE_KEY}',
        'tabId=${ORCA_TAB_ID}',
        'worktreeId=${ORCA_WORKTREE_ID}',
        'env=${ORCA_AGENT_HOOK_ENV}',
        'version=${ORCA_AGENT_HOOK_VERSION}',
        'hook_event_name=${ORCA_ANTIGRAVITY_EVENT}',
        'agentProcess=${orca_agent_process}',
        'tmuxPane=${orca_tmux_pane}'
      ],
      failOnHttpError: true,
      suffix: ' >/dev/null 2>&1'
    }),
    'if [ "$?" -eq 0 ] && [ -n "$orca_stamp_file" ]; then',
    '  [ -d "$orca_stamp_dir" ] || mkdir -m 700 "$orca_stamp_dir" 2>/dev/null || :',
    '  umask 077',
    '  printf \'%s\\n\' "$orca_stamp_val" >"${orca_stamp_file}.$$" 2>/dev/null && mv -f "${orca_stamp_file}.$$" "$orca_stamp_file" 2>/dev/null || rm -f "${orca_stamp_file}.$$" 2>/dev/null',
    'fi',
    'exit 0',
    ''
  ].join('\n')
}
