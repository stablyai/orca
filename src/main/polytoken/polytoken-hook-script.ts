import { WSL_POLYTOKEN_ADMISSION_PATH } from '#shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import {
  posixCurlCommand,
  resolveEndpointCurlConfigLines
} from '../agent-hooks/installation/scripts/posix-hook-curl-config'
import { PROFILE_HEADER } from './polytoken-profile-files'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { buildPosixAgentHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import {
  buildPosixHookSpoolLines,
  POSIX_HOOK_STDIN_DRAIN_COMMAND
} from '../agent-hooks/installation/scripts/hook-stdin-contract'

// Empty stdout and exit 0 let blocking hooks proceed even if Orca is unavailable.
export function polytokenHookScript(directory?: string, wslProfile?: string): string {
  return [
    '#!/bin/sh',
    ...(directory ? [`${PROFILE_HEADER}${Buffer.from(directory).toString('base64url')}`] : []),
    'payload=$({ command -p head -c 262144 2>/dev/null || head -c 262144; } 2>/dev/null)',
    POSIX_HOOK_STDIN_DRAIN_COMMAND,
    // A copied registration must not authorize a different profile.
    ...(directory
      ? [
          `[ "\${POLYTOKEN_CONFIG_PATH:-\${XDG_CONFIG_HOME:-$HOME/.config}/polytoken}" -ef ${quotePosixShell(directory)} ] || exit 0`
        ]
      : []),
    'case "${POLYTOKEN_NON_INTERACTIVE:-}" in 1|true) exit 0 ;; esac',
    'payload="${payload#"${payload%%[![:space:]]*}"}"',
    'case "$payload" in \'{\'*) ;; *) exit 0 ;; esac',
    // The CLI supplies session/model through the environment, not every event body.
    'safe_field() { case "$1" in ""|*[!a-zA-Z0-9._@/:+\\(\\)=-]*) return 1 ;; esac; [ "${#1}" -le 256 ]; }',
    'meta=""',
    'if safe_field "${POLYTOKEN_SESSION_ID:-}"; then meta="\\"session_id\\":\\"$POLYTOKEN_SESSION_ID\\","; fi',
    'if safe_field "${POLYTOKEN_MODEL_NAME:-}"; then meta="$meta\\"model_name\\":\\"$POLYTOKEN_MODEL_NAME\\","; fi',
    'payload="{${meta}${payload#\\{}"',
    ...(wslProfile
      ? ['spool_transition() { :; }']
      : [
          ...buildPosixHookSpoolLines('polytoken', 'POLYTOKEN_HOOK_EVENT'),
          'spool_transition() {',
          '  case "${POLYTOKEN_HOOK_EVENT:-}" in pre_tool_use|post_tool_use|post_tool_use_failure) return 0 ;; esac',
          '  spool_hook_event',
          '}'
        ]),
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    // Publishing a file in WSL grants nothing: only the live desktop may admit an event.
    ...(wslProfile
      ? [
          ...resolveEndpointCurlConfigLines(''),
          '[ -n "$orca_hook_token_cfg" ] || exit 0',
          `admission=$(${posixCurlCommand()} -q -s -o /dev/null -w '%{http_code}' -X POST \\`,
          '  --max-time 0.75 --noproxy 127.0.0.1 -K "$orca_hook_token_cfg" \\',
          `  -H ${quotePosixShell(`X-Orca-Polytoken-Profile: ${wslProfile}`)} \\`,
          `  "http://127.0.0.1:\${ORCA_AGENT_HOOK_PORT}${WSL_POLYTOKEN_ADMISSION_PATH}") || exit 0`,
          '[ "$admission" = 204 ] || exit 0'
        ]
      : []),
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_transition',
    '  exit 0',
    'fi',
    '{',
    ...buildPosixAgentHookPostCommand('polytoken', {
      curlCommand: wslProfile
        ? `curl -q -H ${quotePosixShell(`X-Orca-Polytoken-Profile: ${wslProfile}`)}`
        : undefined
    }),
    '} >/dev/null 2>&1 || spool_transition',
    'exit 0',
    ''
  ].join('\n')
}
