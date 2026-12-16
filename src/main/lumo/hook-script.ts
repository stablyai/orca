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
      'if not "%LUMO_HOOK_EVENT%"=="session_end" goto :post',
      WINDOWS_HOOK_STDIN_DRAIN_COMMAND,
      buildWindowsAgentHookCurlPostCommand('lumo', { eventNameOnly: 'session_end' }),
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
    'if [ "$LUMO_HOOK_EVENT" = session_end ]; then',
    POSIX_HOOK_STDIN_DRAIN_COMMAND,
    `  payload='{"event":"session_end"}'`,
    'else',
    ...buildPosixHookPayloadCapture(),
    'fi',
    ...buildPosixHookSpoolLines('lumo'),
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    '{',
    ...buildPosixAgentHookPostCommand('lumo'),
    '} >/dev/null 2>&1 || spool_hook_event',
    'exit 0',
    ''
  ].join('\n')
}
