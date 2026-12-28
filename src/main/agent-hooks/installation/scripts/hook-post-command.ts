import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import { ORCA_HOOK_RAW_JSON_TRANSPORT } from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { AGENT_HOOK_METADATA_CACHE_DIR } from '#shared/agent-hook-listener/transport/agent-hook-spool'
import {
  escapeCurlConfigValueLines,
  posixCurlCommand,
  resolveCurlFdLine,
  resolveEndpointCurlConfigLines
} from './posix-hook-curl-config'

export { buildPosixFormHookPostCommand } from './posix-hook-curl-config'

const PACK_HOOK_METADATA = `printf '%s\\037%s\\037%s\\037%s\\037%s\\037%s' "$ORCA_PANE_KEY" "$ORCA_TAB_ID" "$ORCA_AGENT_LAUNCH_TOKEN" "$ORCA_WORKTREE_ID" "$ORCA_AGENT_HOOK_ENV" "$ORCA_AGENT_HOOK_VERSION" | base64 | tr -d '\\n'`

/** Defines the pane's file in the endpoint's metadata cache: `orca_hook_cache_file` names it,
 *  `orca_hook_cache_read` reads its two lines (packed header, agent process) and `orca_hook_cache_write`
 *  replaces it; and `orca_hook_pack_metadata`, which reuses the packed header and sibling `.curl` config
 *  while every input matches. */
export function buildPosixHookMetadataCacheLines(): string[] {
  return [
    'orca_hook_cache_file() {',
    '  orca_hook_cache_path=',
    // A stale variable must not create state for an absent Orca installation.
    '  [ -r "${ORCA_AGENT_HOOK_ENDPOINT:-}" ] || return 1',
    '  orca_hook_cache_id=$ORCA_PANE_KEY',
    // Name it like the spool file, which may sit on a Windows drive under WSL.
    '  while :; do case "$orca_hook_cache_id" in *[/:]*) orca_hook_cache_id="${orca_hook_cache_id%%[/:]*}_${orca_hook_cache_id#*[/:]}" ;; *) break ;; esac; done',
    `  orca_hook_cache_path="\${ORCA_AGENT_HOOK_ENDPOINT%/*}/${AGENT_HOOK_METADATA_CACHE_DIR}/pane-$orca_hook_cache_id"`,
    '}',
    // Older scripts read only the first line, and rewrite the file without the second.
    'orca_hook_cache_read() {',
    '  orca_hook_cache_line= orca_hook_cache_agent=',
    '  [ -r "$orca_hook_cache_path" ] || return 0',
    '  { IFS= read -r orca_hook_cache_line; IFS= read -r orca_hook_cache_agent; } 2>/dev/null < "$orca_hook_cache_path"',
    '}',
    'orca_hook_cache_write() {',
    '  [ -d "${1%/*}" ] || mkdir -m 700 "${1%/*}" 2>/dev/null || return 0',
    '  umask 077',
    // Rename so a concurrent event never reads half a line; a failed write must not leave the old lines.
    // `true`, not `:`: a failed redirect on a special builtin exits a POSIX shell.
    `  printf '%s\\n' "$2" \${3:+"$3"} 2>/dev/null > "$1.$$" && mv -f "$1.$$" "$1" 2>/dev/null || { true 2>/dev/null > "$1"; [ ! -e "$1.$$" ] || rm -f "$1.$$" 2>/dev/null; }`,
    '}',
    'orca_hook_meta_curl_write() {',
    '  [ -d "${1%/*}" ] || mkdir -m 700 "${1%/*}" 2>/dev/null || return 1',
    '  umask 077',
    // Keep packed metadata (which embeds launchToken) in an owner-only curl config off argv.
    `  printf 'header = "X-Orca-Agent-Hook-Meta: %s"\\n' "$2" 2>/dev/null > "$1.curl.$$" && mv -f "$1.curl.$$" "$1.curl" 2>/dev/null || { rm -f "$1.curl" "$1.curl.$$" 2>/dev/null; return 1; }`,
    '}',
    'orca_hook_pack_metadata() {',
    // Length prefixes keep different inputs from forming the same key.
    '  orca_hook_meta_key="${#ORCA_PANE_KEY}:$ORCA_PANE_KEY ${#ORCA_TAB_ID}:$ORCA_TAB_ID ${#ORCA_AGENT_LAUNCH_TOKEN}:$ORCA_AGENT_LAUNCH_TOKEN ${#ORCA_WORKTREE_ID}:$ORCA_WORKTREE_ID ${#ORCA_AGENT_HOOK_ENV}:$ORCA_AGENT_HOOK_ENV ${#ORCA_AGENT_HOOK_VERSION}:$ORCA_AGENT_HOOK_VERSION"',
    '  orca_hook_meta_file= orca_hook_meta_curl= orca_hook_cache_agent=',
    '  if orca_hook_cache_file; then',
    '    orca_hook_meta_file=$orca_hook_cache_path',
    '    orca_hook_cache_read',
    '    orca_hook_metadata=${orca_hook_cache_line%% *}',
    '    if [ -n "$orca_hook_metadata" ] && [ "${orca_hook_cache_line#* }" = "$orca_hook_meta_key" ]; then',
    '      orca_hook_meta_curl_line=',
    '      [ ! -r "$orca_hook_meta_file.curl" ] || { IFS= read -r orca_hook_meta_curl_line; } 2>/dev/null < "$orca_hook_meta_file.curl"',
    '      if [ "$orca_hook_meta_curl_line" = "header = \\"X-Orca-Agent-Hook-Meta: $orca_hook_metadata\\"" ] || orca_hook_meta_curl_write "$orca_hook_meta_file" "$orca_hook_metadata"; then',
    '        orca_hook_meta_curl="$orca_hook_meta_file.curl"',
    '      fi',
    '      return 0',
    '    fi',
    '  fi',
    `  orca_hook_metadata=$(${PACK_HOOK_METADATA}) && [ -n "$orca_hook_metadata" ] || return 1`,
    '  if [ -n "$orca_hook_meta_file" ]; then',
    // Write .curl before the cache key so a concurrent hit on the new key never observes an older .curl.
    '    if orca_hook_meta_curl_write "$orca_hook_meta_file" "$orca_hook_metadata"; then',
    '      orca_hook_meta_curl="$orca_hook_meta_file.curl"',
    '    fi',
    '    orca_hook_cache_write "$orca_hook_meta_file" "$orca_hook_metadata $orca_hook_meta_key" "$orca_hook_cache_agent"',
    '  fi',
    '  return 0',
    '}'
  ]
}

type PosixAgentHookPostOptions = {
  curlCommand?: string
  indent?: string
  decisionHeaderVar?: string
  /** Take the header from `buildPosixHookMetadataCacheLines` instead of packing it every event. */
  cachedMetadata?: boolean
  /** Convert -K config paths via wslpath when curlCommand may resolve to Windows curl.exe under WSL. */
  windowsCurlFallback?: boolean
}

export function buildPosixAgentHookPostCommand(
  source: AgentHookSource,
  options: PosixAgentHookPostOptions = {}
): string[] {
  const rawCurlCommand = options.curlCommand ?? 'curl'
  const curlCommand = posixCurlCommand(rawCurlCommand)
  const indent = options.indent ?? '  '
  // Only Claude's and Codex's scripts capture this; the host checks the attachment before trusting it.
  const tmux = source === 'claude' || source === 'codex'
  // Names the decision format the script prints; absent, Orca never waits on plugins.
  const decisionLine = options.decisionHeaderVar
    ? `-H "X-Orca-Hook-Decision: \${${options.decisionHeaderVar}:-}" \\`
    : null
  const url = `"http://127.0.0.1:\${ORCA_AGENT_HOOK_PORT}/hook/${source}"`
  const packMetadata = options.cachedMetadata
    ? ['  orca_hook_pack_metadata && {']
    : [`  orca_hook_metadata=$(${PACK_HOOK_METADATA}) &&`, '  [ -n "$orca_hook_metadata" ] && {']

  const rawJsonInvoke = (
    cfgFlags: readonly string[],
    lineIndent: string,
    prefix = '',
    suffix = ''
  ): string[] => [
    `${lineIndent}${prefix}printf '%s' "$payload" | ${curlCommand} -sS -X POST ${url} \\`,
    `${lineIndent}${indent}--connect-timeout "\${connect_timeout:-0.5}" --max-time "\${max_time:-1.5}" \\`,
    `${lineIndent}${indent}--noproxy "127.0.0.1" \\`,
    ...cfgFlags.map((flag) => `${lineIndent}${indent}${flag} \\`),
    `${lineIndent}${indent}-H "Content-Type: application/json" \\`,
    `${lineIndent}${indent}-H "X-Orca-Agent-Hook-Meta-Encoding: base64" \\`,
    `${lineIndent}${indent}-H "X-Orca-Agent-Process: \${orca_agent_process:-}" \\`,
    ...(tmux ? [`${lineIndent}${indent}-H "X-Orca-Tmux-Pane: \${orca_tmux_pane:-}" \\`] : []),
    ...(source === 'codex'
      ? [`${lineIndent}${indent}-H "X-Orca-Codex-Home: \${CODEX_HOME:-$HOME/.codex}" \\`]
      : []),
    ...(decisionLine ? [`${lineIndent}${indent}${decisionLine}`] : []),
    `${lineIndent}${indent}--data-binary @-${suffix}`
  ]

  const formInvoke = (
    cfgFlags: readonly string[],
    lineIndent: string,
    prefix = '',
    suffix = ''
  ): string[] => [
    `${lineIndent}${prefix}printf '%s' "$payload" | ${curlCommand} -sS -X POST ${url} \\`,
    `${lineIndent}${indent}--connect-timeout "\${connect_timeout:-0.5}" --max-time "\${max_time:-1.5}" \\`,
    `${lineIndent}${indent}--noproxy "127.0.0.1" \\`,
    ...cfgFlags.map((flag) => `${lineIndent}${indent}${flag} \\`),
    `${lineIndent}${indent}-H "Content-Type: application/x-www-form-urlencoded" \\`,
    ...(decisionLine ? [`${lineIndent}${indent}${decisionLine}`] : []),
    `${lineIndent}${indent}--data-urlencode "paneKey=\${ORCA_PANE_KEY}" \\`,
    `${lineIndent}${indent}--data-urlencode "tabId=\${ORCA_TAB_ID}" \\`,
    `${lineIndent}${indent}--data-urlencode "worktreeId=\${ORCA_WORKTREE_ID}" \\`,
    `${lineIndent}${indent}--data-urlencode "env=\${ORCA_AGENT_HOOK_ENV}" \\`,
    `${lineIndent}${indent}--data-urlencode "version=\${ORCA_AGENT_HOOK_VERSION}" \\`,
    `${lineIndent}${indent}--data-urlencode "agentProcess=\${orca_agent_process:-}" \\`,
    ...(tmux ? [`${lineIndent}${indent}--data-urlencode "tmuxPane=\${orca_tmux_pane:-}" \\`] : []),
    ...(source === 'codex'
      ? [`${lineIndent}${indent}--data-urlencode "codexHome=\${CODEX_HOME:-$HOME/.codex}" \\`]
      : []),
    `${lineIndent}${indent}--data-urlencode "payload@-"${suffix}`
  ]

  const rawJsonWindowsBranch = options.windowsCurlFallback
    ? [
        `    case ${rawCurlCommand} in`,
        '      (*.exe)',
        '        orca_win_tok_cfg= orca_win_meta_cfg= orca_win_tmp_cfg=',
        '        [ -z "$orca_hook_token_cfg" ] || orca_win_tok_cfg=$(wslpath -w "$orca_hook_token_cfg" 2>/dev/null || true)',
        '        [ -z "${orca_hook_meta_curl:-}" ] || [ ! -r "$orca_hook_meta_curl" ] || orca_win_meta_cfg=$(wslpath -w "$orca_hook_meta_curl" 2>/dev/null || true)',
        '        if [ -n "$orca_win_tok_cfg" ] && [ -n "$orca_win_meta_cfg" ]; then',
        ...rawJsonInvoke(['-K "$orca_win_tok_cfg"', '-K "$orca_win_meta_cfg"'], '          '),
        '        else',
        ...escapeCurlConfigValueLines('orca_curl_tok', '"$ORCA_AGENT_HOOK_TOKEN"', '          '),
        '          umask 077',
        '          orca_win_tmp_cfg=$(mktemp "${TMPDIR:-/tmp}/.orca-hook-curl.XXXXXX" 2>/dev/null) &&',
        `          printf 'header = "X-Orca-Agent-Hook-Token: %s"\\nheader = "X-Orca-Agent-Hook-Meta: %s"\\n' "$orca_curl_tok" "$orca_hook_metadata" > "$orca_win_tmp_cfg" 2>/dev/null &&`,
        '          orca_win_tmp_path=$(wslpath -w "$orca_win_tmp_cfg" 2>/dev/null) &&',
        ...rawJsonInvoke(['-K "$orca_win_tmp_path"'], '          '),
        '          orca_win_rc=$?',
        '          [ -z "$orca_win_tmp_cfg" ] || rm -f "$orca_win_tmp_cfg" 2>/dev/null || :',
        '          (exit "$orca_win_rc")',
        '        fi',
        '        ;;',
        '      (*)'
      ]
    : []

  const rawJsonPosixIndent = options.windowsCurlFallback ? '        ' : '    '
  const rawJsonPosixBody = options.cachedMetadata
    ? [
        `${rawJsonPosixIndent}if [ -n "$orca_hook_token_cfg" ] && [ -n "\${orca_hook_meta_curl:-}" ] && [ -r "$orca_hook_meta_curl" ]; then`,
        ...rawJsonInvoke(
          ['-K "$orca_hook_token_cfg"', '-K "$orca_hook_meta_curl"'],
          `${rawJsonPosixIndent}  `
        ),
        `${rawJsonPosixIndent}else`,
        resolveCurlFdLine(`${rawJsonPosixIndent}  `),
        ...escapeCurlConfigValueLines(
          'orca_curl_tok',
          '"$ORCA_AGENT_HOOK_TOKEN"',
          `${rawJsonPosixIndent}  `
        ),
        ...rawJsonInvoke(
          ['-K "$orca_curl_fd"'],
          `${rawJsonPosixIndent}  `,
          `printf 'header = "X-Orca-Agent-Hook-Token: %s"\\nheader = "X-Orca-Agent-Hook-Meta: %s"\\n' "$orca_curl_tok" "$orca_hook_metadata" | { `,
          '; } 3<&0'
        ),
        `${rawJsonPosixIndent}fi`
      ]
    : [
        resolveCurlFdLine(rawJsonPosixIndent),
        ...escapeCurlConfigValueLines(
          'orca_curl_tok',
          '"$ORCA_AGENT_HOOK_TOKEN"',
          rawJsonPosixIndent
        ),
        ...rawJsonInvoke(
          ['-K "$orca_curl_fd"'],
          rawJsonPosixIndent,
          `printf 'header = "X-Orca-Agent-Hook-Token: %s"\\nheader = "X-Orca-Agent-Hook-Meta: %s"\\n' "$orca_curl_tok" "$orca_hook_metadata" | { `,
          '; } 3<&0'
        )
      ]

  const formWindowsBranch = options.windowsCurlFallback
    ? [
        `  case ${rawCurlCommand} in`,
        '    (*.exe)',
        ...escapeCurlConfigValueLines('orca_curl_tok', '"$ORCA_AGENT_HOOK_TOKEN"', '      '),
        ...escapeCurlConfigValueLines(
          'orca_curl_launch',
          '"${ORCA_AGENT_LAUNCH_TOKEN:-}"',
          '      '
        ),
        '      umask 077',
        '      orca_win_tmp_cfg=$(mktemp "${TMPDIR:-/tmp}/.orca-hook-curl.XXXXXX" 2>/dev/null) &&',
        `      printf 'header = "X-Orca-Agent-Hook-Token: %s"\\ndata-urlencode = "launchToken=%s"\\n' "$orca_curl_tok" "$orca_curl_launch" > "$orca_win_tmp_cfg" 2>/dev/null &&`,
        '      orca_win_tmp_path=$(wslpath -w "$orca_win_tmp_cfg" 2>/dev/null) &&',
        ...formInvoke(['-K "$orca_win_tmp_path"'], '      '),
        '      orca_win_rc=$?',
        '      [ -z "$orca_win_tmp_cfg" ] || rm -f "$orca_win_tmp_cfg" 2>/dev/null || :',
        '      (exit "$orca_win_rc")',
        '      ;;',
        '    (*)'
      ]
    : []

  const formPosixIndent = options.windowsCurlFallback ? '      ' : '  '
  const formPosixBody = [
    resolveCurlFdLine(formPosixIndent),
    ...escapeCurlConfigValueLines('orca_curl_tok', '"$ORCA_AGENT_HOOK_TOKEN"', formPosixIndent),
    ...escapeCurlConfigValueLines(
      'orca_curl_launch',
      '"${ORCA_AGENT_LAUNCH_TOKEN:-}"',
      formPosixIndent
    ),
    ...formInvoke(
      ['-K "$orca_curl_fd"'],
      formPosixIndent,
      `printf 'header = "X-Orca-Agent-Hook-Token: %s"\\ndata-urlencode = "launchToken=%s"\\n' "$orca_curl_tok" "$orca_curl_launch" | { `,
      '; } 3<&0'
    )
  ]

  return [
    `if [ "\${ORCA_AGENT_HOOK_TRANSPORT:-}" = "${ORCA_HOOK_RAW_JSON_TRANSPORT}" ] && command -v base64 >/dev/null 2>&1 && command -v tr >/dev/null 2>&1; then`,
    ...packMetadata,
    ...(options.cachedMetadata || options.windowsCurlFallback
      ? resolveEndpointCurlConfigLines('    ')
      : []),
    ...rawJsonWindowsBranch,
    ...rawJsonPosixBody,
    ...(options.windowsCurlFallback ? ['        ;;', '    esac'] : []),
    '  }',
    'else',
    ...formWindowsBranch,
    ...formPosixBody,
    ...(options.windowsCurlFallback ? ['      ;;', '  esac'] : []),
    'fi'
  ]
}
