import { CLAUDE_PRE_TOOL_USE_DECISION } from '../../agent-hooks/tool-events/agent-tool-plugin-hooks'
import { CLAUDE_PERMISSION_REQUEST_DECISION } from '../../agent-hooks/server/claude-permission-hook-hold'
import { buildWindowsAgentHookCurlPostCommand } from '../../agent-hooks/installation/commands/windows-agent-hook-post-command'
import { WINDOWS_HOOK_PERMISSION_ANSWER_ARGUMENT } from '../../agent-hooks/installation/commands/windows-native-hook-executable'

// Why 126 s: Orca answers within its 122 s hold; the managed entry's 130 s timeout outlasts both.
const CLAUDE_PERMISSION_ANSWER_WAIT_SECONDS = 126

/** How long the POSIX script's PreToolUse curl waits for Orca's answer. */
export const CLAUDE_PRE_TOOL_USE_ANSWER_WAIT_SECONDS = 8

/**
 * Lets Claude Code's PreToolUse hook print Orca's answer (plugins' `agent.tool.before`), and its
 * PermissionRequest hook print a coordinator's or person's answer, instead of a fixed `{}`. Every
 * other event still prints `{}` before it posts. The answer is printed only when it is a decision
 * for that same event; a timeout, an error or no answer prints `{}`, so Claude asks as usual.
 */
export function buildPosixClaudeDecisionPreludeLines(): string[] {
  return [
    'orca_hook_printed=',
    'orca_hook_answer=',
    'orca_hook_decides=',
    // An early exit (a skip path) still prints the `{}` Claude Code needs.
    'orca_hook_finish() {',
    '  [ -z "$orca_hook_printed" ] || return 0',
    '  if [ -n "$orca_hook_answer" ]; then printf \'%s\\n\' "$orca_hook_answer"; else printf \'{}\\n\'; fi',
    '}',
    'trap orca_hook_finish EXIT'
  ]
}

/** On macOS also sets `orca_hook_tool_event` for the process capture. Every tool payload, PreToolUse and
 *  PermissionRequest included, has the only `"tool_name":` key, so any other event costs one failed search.
 *  Matches bytes: the patterns are ASCII, and UTF-8 matching decodes the whole payload for every pattern. */
export function buildPosixClaudeDecisionModeLines(): string[] {
  return [
    'orca_hook_tool_event= orca_hook_lc=${LC_ALL+1} orca_hook_lc_all=${LC_ALL-}',
    // Only a key is followed by a colon; a quoted value never is. Elsewhere `*` matches at once, so hosts that
    // never reuse the record run main's searches. dash sets no OSTYPE; /proc, which macOS lacks, tells Linux apart.
    `orca_hook_tool_glob='*"tool_name":*' orca_hook_reuses=1; case "\${OSTYPE-}" in darwin*) ;; '') [ ! -r /proc/self/stat ] || orca_hook_tool_glob='*' orca_hook_reuses= ;; *) orca_hook_tool_glob='*' orca_hook_reuses= ;; esac`,
    'LC_ALL=C',
    'case "$payload" in',
    '  $orca_hook_tool_glob) orca_hook_tool_event=$orca_hook_reuses',
    '    case "$payload" in',
    `      *'"hook_event_name":"PreToolUse"'*|*'"hook_event_name": "PreToolUse"'*) orca_hook_decides=${CLAUDE_PRE_TOOL_USE_DECISION}; max_time=${CLAUDE_PRE_TOOL_USE_ANSWER_WAIT_SECONDS} ;;`,
    // An async entry's output is ignored, so it answers `{}` first like any other event.
    `      *'"hook_event_name":"PermissionRequest"'*|*'"hook_event_name": "PermissionRequest"'*) if [ -n "\${ORCA_HOOK_ASYNC:-}" ]; then printf '{}\\n'; orca_hook_printed=1; else orca_hook_decides=${CLAUDE_PERMISSION_REQUEST_DECISION}; max_time=${CLAUDE_PERMISSION_ANSWER_WAIT_SECONDS}; fi ;;`,
    "      *) printf '{}\\n'; orca_hook_printed=1 ;;",
    '    esac ;;',
    "  *) printf '{}\\n'; orca_hook_printed=1 ;;",
    'esac',
    'if [ -n "$orca_hook_lc" ]; then LC_ALL=$orca_hook_lc_all; else unset LC_ALL; fi'
  ]
}

/** Captures the post's reply; a failed curl's partial body is dropped, spooled and answered `{}`. */
export function wrapPosixClaudeDecisionPost(postLines: readonly string[]): string[] {
  return [
    // An event that asked for no decision discards the reply, so it skips the capture subshell.
    'if [ -z "$orca_hook_decides" ]; then',
    ...postLines.map((line, index) =>
      index === postLines.length - 1 ? `${line} >/dev/null 2>&1 || spool_hook_event` : line
    ),
    '  exit 0',
    'fi',
    ...postLines.map((line, index) =>
      index === 0
        ? `orca_hook_reply=$(${line}`
        : index === postLines.length - 1
          ? `${line} 2>/dev/null) || { orca_hook_reply=; spool_hook_event; }`
          : line
    ),
    // Only a decision for the event that asked is printed; anything else stays `{}`.
    'case "$orca_hook_decides:$orca_hook_reply" in',
    `  ${CLAUDE_PRE_TOOL_USE_DECISION}:'{"hookSpecificOutput":{"hookEventName":"PreToolUse"'*'}}') orca_hook_answer=$orca_hook_reply ;;`,
    `  ${CLAUDE_PERMISSION_REQUEST_DECISION}:'{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"'*'}}}') orca_hook_answer=$orca_hook_reply ;;`,
    'esac'
  ]
}

/** The .cmd's PermissionRequest branch: posts, then prints one line, Orca's decision or `{}`. The
 *  guards run in a subroutine, so each of their `exit /b 0` skips still reaches the print. */
export function buildWindowsClaudePermissionAnswerLines(guardLines: readonly string[]): string[] {
  const replyFile = '%ORCA_HOOK_REPLY_FILE%'
  // An even number of quotes: cmd counts escaped ones too, and must see the redirections after them.
  const decisionStart =
    '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":'
  return [
    ':orca_permission_answer',
    'set "ORCA_HOOK_REPLY_FILE=%TEMP%\\orca-claude-hook-%RANDOM%%RANDOM%%RANDOM%.json"',
    // A file keeps the reply's UTF-8 bytes; curl creates it only once a reply arrives.
    `call :orca_permission_post && "%SystemRoot%\\System32\\findstr.exe" /b /l /c:"${decisionStart.replaceAll('"', '\\"')}" "${replyFile}" >nul 2>nul && type "${replyFile}" 2>nul || echo {}`,
    `del "${replyFile}" >nul 2>nul`,
    'exit /b 0',
    ':orca_permission_post',
    ...guardLines,
    buildWindowsAgentHookCurlPostCommand('claude', {
      header: CLAUDE_PERMISSION_REQUEST_DECISION,
      maxTimeSeconds: CLAUDE_PERMISSION_ANSWER_WAIT_SECONDS,
      replyFile
    }),
    // A failed curl may leave part of a reply behind.
    'exit /b %ERRORLEVEL%'
  ]
}

export const WINDOWS_CLAUDE_PERMISSION_ANSWER_BRANCH = `if "%~1"=="${WINDOWS_HOOK_PERMISSION_ANSWER_ARGUMENT}" goto :orca_permission_answer`
