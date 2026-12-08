import { AGENT_HOOK_CURL_CONFIG_FILE_NAME } from '../../../../shared/agent-hook-listener/transport/endpoint-publication'

// Older curl needs C numeric parsing; keep the parent script's UTF-8 locale unchanged.
export function posixCurlCommand(curlCommand = 'curl'): string {
  return `LC_ALL= LC_NUMERIC=C ${curlCommand}`
}

// Keep token/launchToken values safe inside curl -K double-quoted strings with zero forks on normal IDs.
// Balanced case patterns `(pat)` are required so macOS /bin/sh (bash 3.2) parses them inside $(...).
export function escapeCurlConfigValueLines(
  targetVar: string,
  sourceExpr: string,
  indent: string
): string[] {
  return [
    `${indent}${targetVar}=${sourceExpr}`,
    `${indent}case "$${targetVar}" in (*[!A-Za-z0-9._:/-]*) ${targetVar}=$(printf '%s' "$${targetVar}" | LC_ALL=C tr '\\r\\n' '  ' | LC_ALL=C sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g') ;; esac`
  ]
}

export function resolveEndpointCurlConfigLines(indent: string): string[] {
  return [
    `${indent}orca_hook_token_cfg=`,
    `${indent}case "\${ORCA_AGENT_HOOK_ENDPOINT:-}" in (*/*)`,
    `${indent}  orca_hook_token_cfg_cand="\${ORCA_AGENT_HOOK_ENDPOINT%/*}/${AGENT_HOOK_CURL_CONFIG_FILE_NAME}"`,
    `${indent}  orca_hook_token_cfg_line=`,
    // Verify the sibling file matches the active token (handles rollbacks, mixed versions, and PTY-env fallbacks) with zero forks.
    `${indent}  [ ! -r "$orca_hook_token_cfg_cand" ] || { IFS= read -r orca_hook_token_cfg_line; } 2>/dev/null < "$orca_hook_token_cfg_cand"`,
    `${indent}  [ "$orca_hook_token_cfg_line" != "header = \\"X-Orca-Agent-Hook-Token: $ORCA_AGENT_HOOK_TOKEN\\"" ] || orca_hook_token_cfg="$orca_hook_token_cfg_cand"`,
    `${indent};; esac`
  ]
}

export function resolveCurlFdLine(indent: string): string {
  return `${indent}orca_curl_fd=/dev/fd/3; [ -d /dev/fd ] || orca_curl_fd=/proc/self/fd/3`
}

export type PosixFormHookPostOptions = {
  pathname: string
  includeLaunchToken?: boolean
  decisionHeaderVar?: string
  dataUrlencodeFields: readonly string[]
  suffix?: string
  failOnHttpError?: boolean
}

/** Shared POSIX form-urlencoded POST builder that keeps hook/launch tokens off curl's argv. */
export function buildPosixFormHookPostCommand(options: PosixFormHookPostOptions): string[] {
  const curlCommand = posixCurlCommand()
  const url = `"http://127.0.0.1:\${ORCA_AGENT_HOOK_PORT}${options.pathname}"`
  const suffix = options.suffix ?? ''
  const decisionHeaderLine = options.decisionHeaderVar
    ? `-H "X-Orca-Hook-Decision: \${${options.decisionHeaderVar}:-}" \\`
    : null
  const curlLines = (
    cfgFlags: readonly string[],
    lineIndent: string,
    prefix = '',
    tail = ''
  ): string[] => [
    `${lineIndent}${prefix}printf '%s' "$payload" | ${curlCommand} -sS${options.failOnHttpError ? ' --fail' : ''} -X POST ${url} \\`,
    `${lineIndent}  --connect-timeout 0.5 --max-time 1.5 \\`,
    `${lineIndent}  --noproxy "127.0.0.1" \\`,
    ...cfgFlags.map((flag) => `${lineIndent}  ${flag} \\`),
    ...(decisionHeaderLine ? [`${lineIndent}  ${decisionHeaderLine}`] : []),
    `${lineIndent}  -H "Content-Type: application/x-www-form-urlencoded" \\`,
    ...options.dataUrlencodeFields.map((field) => `${lineIndent}  --data-urlencode "${field}" \\`),
    `${lineIndent}  --data-urlencode "payload@-"${tail}`
  ]

  if (options.includeLaunchToken) {
    return [
      '{',
      ...resolveEndpointCurlConfigLines('  '),
      '  if [ -n "$orca_hook_token_cfg" ] && [ -z "${ORCA_AGENT_LAUNCH_TOKEN:-}" ]; then',
      ...curlLines(['-K "$orca_hook_token_cfg"', '--data-urlencode "launchToken="'], '    '),
      '  else',
      resolveCurlFdLine('    '),
      ...escapeCurlConfigValueLines('orca_curl_tok', '"$ORCA_AGENT_HOOK_TOKEN"', '    '),
      ...escapeCurlConfigValueLines('orca_curl_launch', '"${ORCA_AGENT_LAUNCH_TOKEN:-}"', '    '),
      ...curlLines(
        ['-K "$orca_curl_fd"'],
        '    ',
        `printf 'header = "X-Orca-Agent-Hook-Token: %s"\\ndata-urlencode = "launchToken=%s"\\n' "$orca_curl_tok" "$orca_curl_launch" | { `,
        '; } 3<&0'
      ),
      '  fi',
      `}${suffix}`
    ]
  }

  return [
    '{',
    ...resolveEndpointCurlConfigLines('  '),
    '  if [ -n "$orca_hook_token_cfg" ]; then',
    ...curlLines(['-K "$orca_hook_token_cfg"'], '    '),
    '  else',
    resolveCurlFdLine('    '),
    ...escapeCurlConfigValueLines('orca_curl_tok', '"$ORCA_AGENT_HOOK_TOKEN"', '    '),
    ...curlLines(
      ['-K "$orca_curl_fd"'],
      '    ',
      `printf 'header = "X-Orca-Agent-Hook-Token: %s"\\n' "$orca_curl_tok" | { `,
      '; } 3<&0'
    ),
    '  fi',
    `}${suffix}`
  ]
}
