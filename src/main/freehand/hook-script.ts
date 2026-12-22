import { buildWindowsAgentHookCurlPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import { buildPosixAgentHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import {
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsHookEnvironmentGuardLines
} from '../agent-hooks/installation/scripts/hook-stdin-contract'

export function buildFreehandManagedScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      ...buildWindowsHookEnvironmentGuardLines(),
      buildWindowsAgentHookCurlPostCommand('freehand'),
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    // Drain stdin first so Freehand never blocks writing a large command payload to the pipe.
    ...buildPosixHookPayloadCapture(),
    // Stay a silent no-op outside Orca panes.
    'if [ -z "$ORCA_PANE_KEY" ]; then',
    '  exit 0',
    'fi',
    ...buildPosixHookSpoolLines('freehand'),
    // Refresh endpoint credentials for PTYs surviving an Orca restart.
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    'orca_post_freehand_event() {',
    ...buildPosixAgentHookPostCommand('freehand').map((line) => `  ${line}`),
    '}',
    // pre_bash is blocking in Freehand: detach POST with closed pipes so tool execution never stalls.
    'case "$payload" in',
    '  *\'"event": "pre_bash"\'*|*\'"event":"pre_bash"\'*)',
    '    (orca_post_freehand_event </dev/null >/dev/null 2>&1 || spool_hook_event) </dev/null >/dev/null 2>&1 &',
    '    ;;',
    '  *)',
    '    orca_post_freehand_event >/dev/null 2>&1 || spool_hook_event',
    '    ;;',
    'esac',
    'exit 0',
    ''
  ].join('\n')
}
