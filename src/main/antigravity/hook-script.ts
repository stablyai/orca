import { AGENT_HOOK_METADATA_CACHE_DIR } from '../../shared/agent-hook-listener/transport/agent-hook-spool'
import { buildPosixFormHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import {
  buildHookDarwinProcessCaptureLines,
  buildHookLinuxProcCaptureLines
} from '../agent-hooks/installation/scripts/hook-process-capture'
import {
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
  buildPosixHookPayloadCapture,
  POSIX_HOOK_JSON_STDIN,
  buildPosixHookSpoolLines,
  buildWindowsHookEnvironmentGuardLines
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from '../agent-hooks/installation/commands/windows-native-hook-executable'

// Matches ANTIGRAVITY_HANDLED_EXIT_CODE in native/windows-agent-hook/src/main.rs.
const ANTIGRAVITY_NATIVE_HANDLED_EXIT_CODE = 17
// High-frequency tool telemetry events already answered stdout and are skipped by spool_hook_event.
const ASYNC_POSIX_TOOL_EVENT_PATTERN = 'PreToolUse|PostToolUse|PostToolUseFailure|PostToolBatch'

function buildPosixDarwinProcessCacheLines(): string[] {
  return [
    'orca_agy_process_cache_file() {',
    '  orca_agy_cache_path=',
    '  [ -r "${ORCA_AGENT_HOOK_ENDPOINT:-}" ] && [ -n "${ORCA_PANE_KEY:-}" ] || return 1',
    '  orca_agy_cache_id=$ORCA_PANE_KEY',
    '  while :; do case "$orca_agy_cache_id" in *[/:]*) orca_agy_cache_id="${orca_agy_cache_id%%[/:]*}_${orca_agy_cache_id#*[/:]}" ;; *) break ;; esac; done',
    `  orca_agy_cache_path="\${ORCA_AGENT_HOOK_ENDPOINT%/*}/${AGENT_HOOK_METADATA_CACHE_DIR}/antigravity-$orca_agy_cache_id"`,
    '}',
    // Zero-fork cache lookup so detached macOS tool events keep attribution even behind a short-lived sh -c wrapper.
    'orca_agy_process_cache_read() {',
    '  [ -z "$orca_agent_process" ] || return 0',
    '  orca_agy_process_cache_file || return 0',
    '  [ -r "$orca_agy_cache_path" ] || return 0',
    '  orca_agy_cached=',
    '  IFS= read -r orca_agy_cached 2>/dev/null < "$orca_agy_cache_path" || :',
    '  orca_agy_launch_key="${#ORCA_AGENT_LAUNCH_TOKEN}:${ORCA_AGENT_LAUNCH_TOKEN:-}"',
    `  case "$orca_agy_cached" in`,
    `    "$orca_agy_launch_key "[0-9]*' {"pid":'[0-9]*',"platform":"darwin","startTime":"'?*'"}')`,
    '      orca_agy_rest=${orca_agy_cached#"$orca_agy_launch_key "}',
    '      orca_agy_pid=${orca_agy_rest%% *}',
    '      case "$orca_agy_pid" in',
    '        ""|*[!0-9]*) ;;',
    '        *)',
    '          if kill -0 "$orca_agy_pid" 2>/dev/null; then',
    `            case "\${orca_agy_rest#* }" in "{\\"pid\\":$orca_agy_pid,\\"platform\\":\\"darwin\\",\\"startTime\\":\\""?*'"}') orca_agent_process=\${orca_agy_rest#* } ;; esac`,
    '          fi',
    '          ;;',
    '      esac',
    '      ;;',
    '  esac',
    '}',
    // Populated by synchronous turn-boundary events (PreInvocation/PostInvocation/Stop) on macOS.
    'orca_agy_process_cache_write() {',
    '  [ -n "${ORCA_HOOK_AGENT_PID:-}" ] || return 0',
    '  orca_agy_process_cache_file || return 0',
    '  orca_agy_launch_key="${#ORCA_AGENT_LAUNCH_TOKEN}:${ORCA_AGENT_LAUNCH_TOKEN:-}"',
    '  orca_agy_record=${orca_agent_process:+"$orca_agy_launch_key $orca_agent_pid $orca_agent_process"}',
    '  orca_agy_existing=',
    '  [ ! -r "$orca_agy_cache_path" ] || IFS= read -r orca_agy_existing 2>/dev/null < "$orca_agy_cache_path" || :',
    '  [ "$orca_agy_existing" != "$orca_agy_record" ] || return 0',
    '  if [ -z "$orca_agy_record" ]; then',
    '    [ ! -e "$orca_agy_cache_path" ] || rm -f "$orca_agy_cache_path" 2>/dev/null || { true 2>/dev/null > "$orca_agy_cache_path" || :; }',
    '    return 0',
    '  fi',
    '  [ -d "${orca_agy_cache_path%/*}" ] || mkdir -m 700 "${orca_agy_cache_path%/*}" 2>/dev/null || return 0',
    '  umask 077',
    `  printf '%s\\n' "$orca_agy_record" 2>/dev/null > "$orca_agy_cache_path.$$" && mv -f "$orca_agy_cache_path.$$" "$orca_agy_cache_path" 2>/dev/null || { true 2>/dev/null > "$orca_agy_cache_path" || :; [ ! -e "$orca_agy_cache_path.$$" ] || rm -f "$orca_agy_cache_path.$$" 2>/dev/null || :; }`,
    '}'
  ]
}

export function getManagedScript(
  target: 'local' | 'posix' = 'local',
  windowsRuntimePath = process.execPath
): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      // Delayed expansion corrupts literal ! characters in paths and hook coordinates.
      'setlocal DisableDelayedExpansion',
      'if /I "%ORCA_ANTIGRAVITY_EVENT%"=="Stop" (',
      '  echo {"decision":""}',
      ') else if /I not "%ORCA_ANTIGRAVITY_EVENT%"=="PreToolUse" (',
      '  echo {}',
      ')',
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      ...buildWindowsHookEnvironmentGuardLines(),
      // The native reader skips an Electron start, whose cost under load hit agy's 10 s kill (#41298).
      // Drop its stdout: an older copy prints {}, which agy reads as deny. Only the handled code
      // proves this build read stdin; an older copy (0) or a failed start falls back to Node, and a
      // crash (negative NTSTATUS) may have consumed stdin, so it skips a duplicate post.
      `if exist "%~dp0${WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME}" (`,
      `  "%~dp0${WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME}" antigravity >nul 2>nul`,
      `  if errorlevel ${ANTIGRAVITY_NATIVE_HANDLED_EXIT_CODE} if not errorlevel ${ANTIGRAVITY_NATIVE_HANDLED_EXIT_CODE + 1} exit /b 0`,
      '  if not errorlevel 0 exit /b 0',
      ')',
      'set "ELECTRON_RUN_AS_NODE=1"',
      'set "BUN_BE_BUN=1"',
      'set "BUN_OPTIONS="',
      `if not defined ORCA_AGENT_HOOK_NODE set "ORCA_AGENT_HOOK_NODE=${windowsRuntimePath.replaceAll('%', '%%')}"`,
      // Run from Orca's own hooks directory so BUN_BE_BUN cannot autoload untrusted repo bunfig.toml/.env; fail closed if pushd fails.
      'pushd "%~dp0" >nul 2>nul || exit /b 0',
      '"%ORCA_AGENT_HOOK_NODE%" "%~dp0antigravity-hook-post.cjs" >nul 2>nul',
      'popd >nul 2>nul',
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  const deliveryBody = [
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  return 0',
    'fi',
    // Keep large payloads and tokens off command lines.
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
      suffix: ' >/dev/null 2>&1 || spool_hook_event'
    })
  ]

  return [
    '#!/bin/sh',
    'case "$ORCA_ANTIGRAVITY_EVENT" in',
    '  Stop)',
    '    printf \'{"decision":""}\\n\'',
    '    ;;',
    '  PreToolUse)',
    '    ;;',
    '  *)',
    '    printf "{}\\n"',
    '    ;;',
    'esac',
    // Events without stdin still need a status post.
    ...buildPosixHookPayloadCapture('empty-object', POSIX_HOOK_JSON_STDIN),
    // Resolve Linux /proc identity (zero forks) and tmux pane before detaching while any wrapper is still alive.
    ...buildHookLinuxProcCaptureLines(),
    ...buildPosixHookSpoolLines('antigravity', 'ORCA_ANTIGRAVITY_EVENT'),
    ...buildPosixDarwinProcessCacheLines(),
    'orca_capture_darwin_process() {',
    ...buildHookDarwinProcessCaptureLines().map((line) => `  ${line}`),
    '}',
    'orca_deliver_antigravity_event() {',
    ...deliveryBody.map((line) => `  ${line}`),
    '}',
    'case "${ORCA_ANTIGRAVITY_EVENT:-}" in',
    `  ${ASYNC_POSIX_TOOL_EVENT_PATTERN})`,
    // swarm_wait parks the upcoming Stop; keep its tool hooks synchronous so Stop never races ahead of them.
    '    orca_agy_sync= orca_hook_lc=${LC_ALL+1} orca_hook_lc_all=${LC_ALL-}',
    '    LC_ALL=C',
    '    case "$payload" in *\'"swarm_wait"\'*) orca_agy_sync=1 ;; esac',
    '    if [ -n "$orca_hook_lc" ]; then LC_ALL=$orca_hook_lc_all; else unset LC_ALL; fi',
    '    if [ -z "$orca_agy_sync" ]; then',
    '      orca_agy_process_cache_read',
    // Detach after stdout and stdin drain; close inherited FDs before forking so agy never waits on pipe EOF.
    '      exec </dev/null >/dev/null 2>&1 3>&- 4>&- 5>&- 6>&- 7>&- 8>&- 9>&-',
    '      { [ -n "$orca_agent_process" ] || orca_capture_darwin_process; orca_deliver_antigravity_event; } &',
    '      exit 0',
    '    fi',
    '    ;;',
    'esac',
    'orca_capture_darwin_process',
    '[ -r /proc/self/stat ] || orca_agy_process_cache_write',
    'orca_deliver_antigravity_event',
    'exit 0',
    ''
  ].join('\n')
}

export function getWindowsWrapperScript(eventName: string): string {
  return [
    '@echo off',
    // Preserve literal ! characters in the percent-expanded hooks path.
    'setlocal DisableDelayedExpansion',
    `set "ORCA_ANTIGRAVITY_EVENT=${eventName}"`,
    'set "ORCA_ANTIGRAVITY_CORE=%~dp0antigravity-hook.cmd"',
    'if not exist "%ORCA_ANTIGRAVITY_CORE%" goto :missing_core',
    '"%ORCA_ANTIGRAVITY_CORE%"',
    ':missing_core',
    'if /I "%ORCA_ANTIGRAVITY_EVENT%"=="Stop" (',
    '  echo {"decision":""}',
    ') else if /I not "%ORCA_ANTIGRAVITY_EVENT%"=="PreToolUse" (',
    '  echo {}',
    ')',
    ...buildWindowsHookEnvironmentGuardLines(),
    'exit /b 0',
    ''
  ].join('\r\n')
}
