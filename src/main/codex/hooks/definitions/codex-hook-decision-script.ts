import { CODEX_PRE_TOOL_USE_DECISION } from '../../../agent-hooks/tool-events/agent-tool-plugin-hooks'

// Fits inside Codex's 10 s managed hook timeout while outlasting Orca's 6 s decision budget.
const CODEX_PRE_TOOL_USE_ANSWER_WAIT_SECONDS = 8
const CODEX_WSL_FALLBACK_CONNECT_SECONDS = 3
const CODEX_WSL_FALLBACK_DEFAULT_MAX_SECONDS = 5

/** Marks Codex PreToolUse payloads for synchronous decision capture; other events stay fire-and-forget. */
export function buildPosixCodexDecisionModeLines(): string[] {
  return [
    'orca_hook_decides=',
    'orca_hook_lc=${LC_ALL+1} orca_hook_lc_all=${LC_ALL-}',
    'LC_ALL=C',
    'case "$payload" in',
    `  *'"hook_event_name":"PreToolUse"'*|*'"hook_event_name": "PreToolUse"'*) orca_hook_decides=${CODEX_PRE_TOOL_USE_DECISION} ;;`,
    'esac',
    'if [ -n "$orca_hook_lc" ]; then LC_ALL=$orca_hook_lc_all; else unset LC_ALL; fi'
  ]
}

/** Prints only a single-line Codex PreToolUse decision JSON; any other reply fails open with empty stdout. */
export function buildPosixCodexDecisionReplyHelperLines(): string[] {
  return [
    'print_codex_hook_decision() {',
    '  orca_hook_reply="$1"',
    '  [ -n "$orca_hook_reply" ] || return 0',
    "  orca_hook_nl=$(printf '\\n.')",
    '  orca_hook_nl=${orca_hook_nl%.}',
    '  orca_hook_matched=',
    '  orca_hook_lc=${LC_ALL+1} orca_hook_lc_all=${LC_ALL-}',
    '  LC_ALL=C',
    '  case "$orca_hook_reply" in',
    '    *"$orca_hook_nl"*) ;;',
    '    \'{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","updatedInput":{\'*\'}}}\'|\'{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"\'*\'"}}\') orca_hook_matched=1 ;;',
    '  esac',
    '  if [ -n "$orca_hook_lc" ]; then LC_ALL=$orca_hook_lc_all; else unset LC_ALL; fi',
    '  if [ -n "$orca_hook_matched" ]; then',
    '    printf \'%s\\n\' "$orca_hook_reply"',
    '  fi',
    '  return 0',
    '}'
  ]
}

/** Posts non-PreToolUse events fire-and-forget; waits within one shared budget on PreToolUse (WSL fallback included). */
export function buildPosixCodexDecisionDispatchLines(): string[] {
  return [
    'if [ -z "$orca_hook_decides" ]; then',
    '  if post_codex_hook curl >/dev/null 2>&1; then',
    '    exit 0',
    '  fi',
    '  if is_wsl_runtime; then',
    '    windows_curl=$(command -v curl.exe 2>/dev/null || true)',
    '    if [ -n "$windows_curl" ] && [ -x "$windows_curl" ]; then',
    `      if post_codex_hook "$windows_curl" ${CODEX_WSL_FALLBACK_CONNECT_SECONDS} ${CODEX_WSL_FALLBACK_DEFAULT_MAX_SECONDS} >/dev/null 2>&1; then`,
    '        exit 0',
    '      fi',
    '    fi',
    '  fi',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    'orca_hook_wsl=',
    'orca_hook_started=',
    'if is_wsl_runtime; then',
    '  orca_hook_wsl=1',
    '  orca_hook_started=$(date +%s 2>/dev/null || true)',
    'fi',
    `if orca_hook_reply=$(post_codex_hook curl 0.5 ${CODEX_PRE_TOOL_USE_ANSWER_WAIT_SECONDS} 2>/dev/null); then`,
    '  print_codex_hook_decision "$orca_hook_reply"',
    '  exit 0',
    'fi',
    'if [ -n "$orca_hook_wsl" ]; then',
    '  windows_curl=$(command -v curl.exe 2>/dev/null || true)',
    '  if [ -n "$windows_curl" ] && [ -x "$windows_curl" ]; then',
    `    orca_hook_remaining=${CODEX_PRE_TOOL_USE_ANSWER_WAIT_SECONDS}`,
    '    case "$orca_hook_started" in',
    `      ''|*[!0-9]*) orca_hook_remaining=${CODEX_WSL_FALLBACK_DEFAULT_MAX_SECONDS} ;;`,
    '      *)',
    '        orca_hook_now=$(date +%s 2>/dev/null || true)',
    '        case "$orca_hook_now" in',
    `          ''|*[!0-9]*) orca_hook_remaining=${CODEX_WSL_FALLBACK_DEFAULT_MAX_SECONDS} ;;`,
    '          *)',
    '            orca_hook_elapsed=$((orca_hook_now - orca_hook_started))',
    '            if [ "$orca_hook_elapsed" -lt 0 ]; then orca_hook_elapsed=0; fi',
    `            orca_hook_remaining=$((${CODEX_PRE_TOOL_USE_ANSWER_WAIT_SECONDS} - orca_hook_elapsed))`,
    '            ;;',
    '        esac',
    '        ;;',
    '    esac',
    '    if [ "$orca_hook_remaining" -gt 0 ]; then',
    `      orca_hook_win_connect=${CODEX_WSL_FALLBACK_CONNECT_SECONDS}`,
    '      if [ "$orca_hook_remaining" -lt "$orca_hook_win_connect" ]; then',
    '        orca_hook_win_connect=$orca_hook_remaining',
    '      fi',
    '      if orca_hook_reply=$(post_codex_hook "$windows_curl" "$orca_hook_win_connect" "$orca_hook_remaining" 2>/dev/null); then',
    '        print_codex_hook_decision "$orca_hook_reply"',
    '        exit 0',
    '      fi',
    '    fi',
    '  fi',
    'fi'
  ]
}
