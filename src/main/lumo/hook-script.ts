import { buildWindowsAgentHookCurlPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import { buildPosixAgentHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import {
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsHookEnvironmentGuardLines,
  POSIX_HOOK_STDIN_DRAIN_COMMAND,
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
  WINDOWS_HOOK_STDIN_DRAIN_COMMAND
} from '../agent-hooks/installation/scripts/hook-stdin-contract'

export function getLumoHookScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      'if not defined LUMO_SOCKET exit /b 0',
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      ...buildWindowsHookEnvironmentGuardLines(),
      'if "%LUMO_HOOK_EVENT%"=="post_tool" goto :eventOnly',
      'if not "%LUMO_HOOK_EVENT%"=="session_end" goto :post',
      ':eventOnly',
      WINDOWS_HOOK_STDIN_DRAIN_COMMAND,
      buildWindowsAgentHookCurlPostCommand('lumo', { eventNameOnly: '%LUMO_HOOK_EVENT%' }),
      'exit /b 0',
      ':post',
      buildWindowsAgentHookCurlPostCommand('lumo'),
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    'socket_name=${LUMO_SOCKET##*/}',
    'if [ "$socket_name" != "ui-$ORCA_HOOK_AGENT_PID.sock" ]; then',
    POSIX_HOOK_STDIN_DRAIN_COMMAND,
    '  exit 0',
    'fi',
    'if [ "$LUMO_HOOK_EVENT" = session_end ] || [ "$LUMO_HOOK_EVENT" = post_tool ]; then',
    POSIX_HOOK_STDIN_DRAIN_COMMAND,
    `  payload=$(printf '{"event":"%s"}' "$LUMO_HOOK_EVENT")`,
    'else',
    ...buildPosixHookPayloadCapture(),
    'fi',
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -n "$ORCA_AGENT_HOOK_PORT" ] && [ -n "$ORCA_AGENT_HOOK_TOKEN" ] && [ -n "$ORCA_PANE_KEY" ]; then',
    '  {',
    ...buildPosixAgentHookPostCommand('lumo'),
    '  } >/dev/null 2>&1 && exit 0',
    'fi',
    'case "$LUMO_HOOK_EVENT" in pre_tool|post_tool) exit 0 ;; esac',
    ...buildPosixHookSpoolLines('lumo'),
    'spool_hook_event',
    'exit 0',
    ''
  ].join('\n')
}
