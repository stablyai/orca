import { readFile } from 'node:fs/promises'
import {
  buildPosixFormHookPostCommand,
  buildPosixHookMetadataCacheLines
} from '../../agent-hooks/installation/scripts/hook-post-command'
import { buildHookProcessCapture } from '../../agent-hooks/installation/scripts/hook-process-capture'
import { refreshManagedScriptIfPresent } from '../../agent-hooks/installation/scripts/managed-hook-script-refresh'
import {
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
  buildPosixHookPayloadCapture,
  POSIX_HOOK_BOUNDED_STDIN,
  buildPosixHookSpoolLines,
  buildWindowsCmdPaneEarlyExitLine,
  buildWindowsHookCoordinateGuardLines
} from '../../agent-hooks/installation/scripts/hook-stdin-contract'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from '../../agent-hooks/installation/commands/windows-native-hook-executable'
import { getAntigravityNoOpStdout } from './hook-events'

// Matches ANTIGRAVITY_HANDLED_EXIT_CODE in native/windows-agent-hook/src/main.rs.
const ANTIGRAVITY_NATIVE_HANDLED_EXIT_CODE = 17
const WINDOWS_RUNTIME_PATH_LINE =
  /^if not defined ORCA_AGENT_HOOK_NODE set "ORCA_AGENT_HOOK_NODE=([^\r\n"]+)"\r?$/m

function extractWindowsRuntimePath(scriptContent: string): string | undefined {
  const match = WINDOWS_RUNTIME_PATH_LINE.exec(scriptContent)
  return match ? match[1].replaceAll('%%', '%') : undefined
}

async function resolvePreservedWindowsRuntimePath(
  scriptPath: string,
  buildScript: (runtimePath: string | undefined) => string
): Promise<string> {
  const existing = await readFile(scriptPath, 'utf8').catch(() => null)
  const embedded = existing === null ? undefined : extractWindowsRuntimePath(existing)
  return embedded !== undefined && existing === buildScript(embedded) ? embedded : process.execPath
}

export async function refreshAntigravityScriptsIfPresent(
  entries: readonly (readonly [string, (runtimePath: string | undefined) => string])[],
  resolveRuntimePath: (() => Promise<string>) | null
): Promise<void> {
  const runtimePath =
    process.platform === 'win32' && resolveRuntimePath ? await resolveRuntimePath() : undefined
  for (const [scriptPath, buildScript] of entries) {
    const effectiveRuntimePath =
      process.platform === 'win32' && !resolveRuntimePath
        ? await resolvePreservedWindowsRuntimePath(scriptPath, buildScript)
        : runtimePath
    await refreshManagedScriptIfPresent(scriptPath, buildScript(effectiveRuntimePath))
  }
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
      buildWindowsCmdPaneEarlyExitLine(),
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      ...buildWindowsHookCoordinateGuardLines(),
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
    ...buildPosixHookPayloadCapture('empty-object', POSIX_HOOK_BOUNDED_STDIN),
    'orca_hook_tool_event=',
    'case "${ORCA_ANTIGRAVITY_EVENT:-}" in PreToolUse|PostToolUse|PostToolUseFailure|PostToolBatch) orca_hook_tool_event=1 ;; esac',
    ...buildPosixHookMetadataCacheLines(),
    ...buildHookProcessCapture({ reuseOnToolEvents: true, createCacheFile: true }),
    ...buildPosixHookSpoolLines('antigravity', 'ORCA_ANTIGRAVITY_EVENT'),
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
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
    }),
    'exit 0',
    ''
  ].join('\n')
}

export function getWindowsWrapperScript(eventName: string): string {
  return [
    '@echo off',
    // Preserve literal ! characters in the percent-expanded hooks path.
    'setlocal DisableDelayedExpansion',
    buildWindowsCmdPaneEarlyExitLine({ fallbackStdout: getAntigravityNoOpStdout(eventName) }),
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
    ...buildWindowsHookCoordinateGuardLines(),
    'exit /b 0',
    ''
  ].join('\r\n')
}
