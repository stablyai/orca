import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { ORCA_SCRUB_SAFE_PANE_ENV } from '../../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'

export type PosixHookEmptyPayloadPolicy = 'exit' | 'empty-object'

/** Canonical Orca pane identity environment variable. */
export const ORCA_PANE_ENV = 'ORCA_PANE_KEY' as const

/** Exact neutral stdout replies Orca emits when skipping or no-oping gate/lifecycle hooks. */
export const MANAGED_HOOK_NEUTRAL_STDOUT_LITERALS = [
  '{}',
  '{"continue":true}',
  '{"decision":""}'
] as const

export type PaneGuardOptions = {
  /** Also admit `ORCA_AGENT_PANE` for callers/hosts that restore the scrub-safe alias. */
  acceptScrubSafeAlias?: boolean
  /** Exact neutral stdout line emitted via shell builtins before exiting 0 outside Orca. */
  fallbackStdout?: string
}

/** Default-form POSIX test expression for Orca pane presence (safe under Grok static prechecks). */
export function buildPosixPaneGuardTest(
  options: Pick<PaneGuardOptions, 'acceptScrubSafeAlias'> = {}
): string {
  return options.acceptScrubSafeAlias
    ? `[ -n "\${${ORCA_PANE_ENV}-}\${${ORCA_SCRUB_SAFE_PANE_ENV}-}" ]`
    : `[ -n "\${${ORCA_PANE_ENV}-}" ]`
}

/** One-line POSIX early exit outside Orca: builtin neutral reply (if any) + `exit 0`, no stdin read. */
export function buildPosixPaneEarlyExitCommand(options: PaneGuardOptions = {}): string {
  const test = buildPosixPaneGuardTest(options)
  if (options.fallbackStdout === undefined) {
    return `${test} || exit 0`
  }
  return `${test} || { printf '%s\\n' ${quotePosixShell(options.fallbackStdout)}; exit 0; }`
}

/** Windows `cmd.exe` condition checking pane identity without expanding values. */
export function buildWindowsCmdPaneGuardCondition(
  options: Pick<PaneGuardOptions, 'acceptScrubSafeAlias'> = {}
): string {
  return options.acceptScrubSafeAlias
    ? `if not defined ${ORCA_PANE_ENV} if not defined ${ORCA_SCRUB_SAFE_PANE_ENV}`
    : `if not defined ${ORCA_PANE_ENV}`
}

/** Windows `.cmd` early exit outside Orca, placed before endpoint load or stdin reads. */
export function buildWindowsCmdPaneEarlyExitLine(options: PaneGuardOptions = {}): string {
  const check = buildWindowsCmdPaneGuardCondition(options)
  if (options.fallbackStdout === undefined) {
    return `${check} exit /b 0`
  }
  return `${check} (echo ${options.fallbackStdout}& exit /b 0)`
}

// Use the default PATH to drain stdin on stripped-PATH/NixOS hosts and avoid repo-local cat.
export const POSIX_HOOK_STDIN_READER = '{ command -p cat 2>/dev/null || cat; }'
export const POSIX_HOOK_STDIN_DRAIN_COMMAND = `${POSIX_HOOK_STDIN_READER} >/dev/null 2>&1 || :`
/** Tail-position drain: replaces the shell with /bin/cat instead of forking a child process. */
export const POSIX_HOOK_STDIN_EXEC_DRAIN_COMMAND = `if { [ -p /dev/stdin ] || [ -S /dev/stdin ]; } && [ -f /bin/cat ] && [ -x /bin/cat ]; then exec /bin/cat >/dev/null 2>&1; fi; ${POSIX_HOOK_STDIN_DRAIN_COMMAND}`
/** Neutral JSON answer before tail-exec draining; ignores SIGPIPE so a closed stdout cannot abort the drain. */
export const POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND = `trap '' PIPE; printf '{}\\n' 2>/dev/null || :; ${POSIX_HOOK_STDIN_EXEC_DRAIN_COMMAND}`
/** For writers that may hold stdin open: drain in the background so the hook still returns at once. */
export const POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND = `{ exec 3<&0; { ${POSIX_HOOK_STDIN_READER} <&3 || :; } >/dev/null 2>&1 & }`

/** Leave startup headroom within Grok's 10-second hook budget. */
export const POSIX_HOOK_JSON_STDIN_FIRST_BYTE_TIMEOUT_SECONDS = 5
/** Stop stalled input that never forms complete JSON. */
export const POSIX_HOOK_JSON_STDIN_IDLE_TIMEOUT_SECONDS = 1.5
/** Caps held-open stdin at 3 s so stdin + 1.5 s curl stays well under agy's 10 s kill; normal EOF returns immediately. */
export const POSIX_HOOK_BOUNDED_STDIN_TIMEOUT_SECONDS = 3

// Grok keeps stdin open: return complete JSON unchanged, decode incrementally, and fail only before reading.
const POSIX_HOOK_JSON_STDIN_PYTHON = [
  'import codecs, json, os, select',
  'text = ""',
  'try:',
  '    decoder = codecs.getincrementaldecoder("utf-8")("replace")',
  `    timeout = ${POSIX_HOOK_JSON_STDIN_FIRST_BYTE_TIMEOUT_SECONDS}.0`,
  '    while 1:',
  '        if not select.select([0], [], [], timeout)[0]:',
  '            text += decoder.decode(b"", True)',
  '            break',
  '        chunk = os.read(0, 65536)',
  '        if not chunk:',
  '            text += decoder.decode(b"", True)',
  '            break',
  `        timeout = ${POSIX_HOOK_JSON_STDIN_IDLE_TIMEOUT_SECONDS}`,
  '        text += decoder.decode(chunk)',
  // raw_decode rejects leading whitespace.
  '        value = text.lstrip()',
  '        if not value:',
  '            continue',
  '        try:',
  '            end = json.JSONDecoder().raw_decode(value)[1]',
  '        except ValueError:',
  '            continue',
  '        text = value[:end]',
  '        break',
  'except Exception:',
  '    pass',
  'try:',
  // Write bytes to bypass the locale-dependent stdout encoder.
  '    data = text.encode("utf-8")',
  '    written = 0',
  '    while written < len(data):',
  '        written += os.write(1, data[written:])',
  'except Exception:',
  '    pass'
].join('\n')

// Embed the script once to avoid oversized command lines flagged by EDR.
const POSIX_HOOK_JSON_STDIN_PYTHON_VAR = 'orca_hook_json_stdin_py'
export const POSIX_HOOK_JSON_STDIN_PRELUDE: readonly string[] = [
  `${POSIX_HOOK_JSON_STDIN_PYTHON_VAR}='${POSIX_HOOK_JSON_STDIN_PYTHON}'`
]

const jsonStdinInterpreter = (name: string): string =>
  `command -p ${name} -c "$${POSIX_HOOK_JSON_STDIN_PYTHON_VAR}" 2>/dev/null`

// An invalid HOME stalls macOS's Python stub; unset it only inside the payload-capture subshell.
const POSIX_HOOK_JSON_STDIN_HOME_GUARD = '{ [ -d "${HOME:-}" ] || unset HOME; }'

// Python 2.7 compatibility avoids falling back to a hanging cat on older hosts.
export const POSIX_HOOK_JSON_STDIN_READER = `${POSIX_HOOK_JSON_STDIN_HOME_GUARD}; ${jsonStdinInterpreter('python3')} || ${jsonStdinInterpreter('python')} || ${POSIX_HOOK_STDIN_READER}`

/** Emit prelude before capture when overriding the reader for callers that keep stdin open. */
export type PosixHookStdinReader = {
  readonly reader: string
  readonly prelude: readonly string[]
}

export const POSIX_HOOK_JSON_STDIN: PosixHookStdinReader = {
  reader: POSIX_HOOK_JSON_STDIN_READER,
  prelude: POSIX_HOOK_JSON_STDIN_PRELUDE
}

/** Same bytes as the default reader; the capture subshell becomes cat itself instead of forking it. */
export const POSIX_HOOK_STDIN_EXEC: PosixHookStdinReader = {
  reader: `if [ -x /bin/cat ]; then exec /bin/cat 2>/dev/null; fi; ${POSIX_HOOK_STDIN_READER}`,
  prelude: []
}

/** Fast cat with a POSIX watchdog killed on normal EOF; bounds stdin if a host leaves it open. */
const POSIX_HOOK_BOUNDED_STDIN_READER = [
  'exec 2>/dev/null 3<&0',
  'orca_cat_bin=/bin/cat',
  '[ -x "$orca_cat_bin" ] || orca_cat_bin=$(command -p -v cat || command -v cat || printf cat)',
  'if [ -x /bin/sleep ]; then orca_sleep_bin=/bin/sleep; elif [ -x /usr/bin/sleep ]; then orca_sleep_bin=/usr/bin/sleep; else orca_sleep_bin=$(command -p -v sleep || command -v sleep || printf sleep); fi',
  '"$orca_cat_bin" <&3 3<&- &',
  'orca_cat_pid=$!',
  '(',
  '  trap \'orca_sleep_pid=$!; [ -z "$orca_sleep_pid" ] || [ "$orca_sleep_pid" = "$orca_cat_pid" ] || kill "$orca_sleep_pid"; exit 0\' TERM INT',
  `  "$orca_sleep_bin" ${POSIX_HOOK_BOUNDED_STDIN_TIMEOUT_SECONDS} </dev/null >/dev/null 3<&- &`,
  '  wait "$!" && kill "$orca_cat_pid"',
  ') </dev/null >/dev/null 3<&- &',
  'orca_wd_pid=$!',
  'wait "$orca_cat_pid"',
  'kill "$orca_wd_pid"',
  'exec 3<&-'
].join('\n  ')

export const POSIX_HOOK_BOUNDED_STDIN: PosixHookStdinReader = {
  reader: `\n  ${POSIX_HOOK_BOUNDED_STDIN_READER}\n`,
  prelude: []
}

// POSIX hooks must drain stdin before any no-op exit to prevent agent-side broken pipes.
export function buildPosixHookPayloadCapture(
  emptyPayloadPolicy: PosixHookEmptyPayloadPolicy = 'exit',
  stdinReader: PosixHookStdinReader = { reader: POSIX_HOOK_STDIN_READER, prelude: [] }
): string[] {
  const emptyPayloadLines =
    emptyPayloadPolicy === 'empty-object' ? ["  payload='{}'"] : ['  exit 0']
  return [
    ...stdinReader.prelude,
    `payload=$(${stdinReader.reader})`,
    'if [ -z "$payload" ]; then',
    ...emptyPayloadLines,
    'fi'
  ]
}

export type PosixHookSpoolOptions = {
  /** Only the WSL guest Claude hook spools tool events for relay hand-over. */
  spoolToolEvents?: boolean
}

/** Providers with out-of-band event names need eventNameVar for spool filtering and replay. */
export function buildPosixHookSpoolLines(
  source: string,
  eventNameVar?: string,
  options?: PosixHookSpoolOptions
): string[] {
  // Pass substitutions as printf arguments; single-quoted formats would emit them literally.
  const eventFormat = eventNameVar ? '"hookEventName":"%s",' : ''
  const eventArg = eventNameVar ? ` "$(spool_json_escape "\${${eventNameVar}:-}")"` : ''
  const spoolRecordLine = "  { printf '\\n{".concat(
    eventFormat,
    '"paneKey":"%s","tabId":"%s","worktreeId":"%s","env":"%s","version":"%s","launchToken":"%s","source":"%s","receivedAt":%s,"agentProcess":"%s","tmuxPane":"%s","payload":%s}\\n\'',
    eventArg,
    ' "$(spool_json_escape "${ORCA_PANE_KEY:-}")" "$(spool_json_escape "${ORCA_TAB_ID:-}")" "$(spool_json_escape "${ORCA_WORKTREE_ID:-}")" "$(spool_json_escape "${ORCA_AGENT_HOOK_ENV:-}")" "$(spool_json_escape "${ORCA_AGENT_HOOK_VERSION:-}")" "$(spool_json_escape "${ORCA_AGENT_LAUNCH_TOKEN:-}")" "$(spool_json_escape "',
    source,
    '")" "$spool_now" "$(spool_json_escape "${orca_agent_process:-}")" "$(spool_json_escape "${orca_tmux_pane:-}")" "$spool_payload"; } >> "$spool_file" 2>/dev/null || :'
  )
  const spoolClaudeToolEvents = source === 'claude' && options?.spoolToolEvents === true
  const skipToolEventLine = eventNameVar
    ? `  case "\${${eventNameVar}:-}" in PreToolUse|PostToolUse|PostToolUseFailure|PostToolBatch) return 0 ;; esac`
    : // Tool events are too frequent to spool; Gemini names its own BeforeTool/AfterTool.
      '  case "$payload" in *\'"PreToolUse"\'*|*\'"PostToolUse"\'*|*\'"PostToolUseFailure"\'*|*\'"hook_event_name":"PostToolBatch"\'*|*\'"hook_event_name": "PostToolBatch"\'*|*\'"hook_event_name":"BeforeTool"\'*|*\'"hook_event_name":"AfterTool"\'*) return 0 ;; esac'
  // Keep 1 MiB of the 5 MiB per-pane spool reserved for non-tool events such as Stop.
  const claudeToolCapLine = eventNameVar
    ? `  case "\${${eventNameVar}:-}" in PreToolUse|PostToolUse|PostToolUseFailure|PostToolBatch) [ $((spool_size + \${#payload})) -lt 4194304 ] || return 0 ;; esac`
    : '  case "$payload" in *\'"PreToolUse"\'*|*\'"PostToolUse"\'*|*\'"PostToolUseFailure"\'*|*\'"hook_event_name":"PostToolBatch"\'*|*\'"hook_event_name": "PostToolBatch"\'*) [ $((spool_size + ${#payload})) -lt 4194304 ] || return 0 ;; esac'
  return [
    'spool_hook_event() {',
    ...(spoolClaudeToolEvents ? [] : [skipToolEventLine]),
    '  [ -n "${ORCA_AGENT_HOOK_ENDPOINT:-}" ] || return 0',
    // Stale endpoint variables outside Orca must not accumulate unattributed spool records.
    '  [ -n "${ORCA_PANE_KEY:-}" ] || return 0',
    // A stale variable must not create spool state for an absent Orca installation.
    '  [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ] || return 0',
    '  spool_base=${ORCA_AGENT_HOOK_ENDPOINT%/*}',
    '  spool_dir="$spool_base/spool"',
    '  mkdir -p "$spool_dir" 2>/dev/null || return 0',
    '  chmod 700 "$spool_dir" 2>/dev/null || :',
    "  spool_id=$(printf %s \"${ORCA_PANE_KEY:-unknown}\" | tail -c 36 | tr '/:' '__')",
    '  spool_file="$spool_dir/pane-$spool_id.jsonl"',
    '  if [ -f "$spool_file" ] && find "$spool_file" -mtime +7 -print -quit 2>/dev/null | grep -q .; then : > "$spool_file"; fi',
    '  [ -f "$spool_file" ] || : > "$spool_file"',
    '  spool_size=$(wc -c < "$spool_file" 2>/dev/null || printf 0)',
    '  [ "$spool_size" -lt 5242880 ] || return 0',
    ...(spoolClaudeToolEvents ? [claudeToolCapLine] : []),
    "  spool_now=$(date +%s%3N 2>/dev/null || printf '')",
    '  case "$spool_now" in \'\'|*[!0-9]*) spool_now=$(date +%s 2>/dev/null || printf 0); spool_now=$((spool_now * 1000)) ;; esac',
    // Plain IDs need no filter. sed edits one line at a time, so tr folds line breaks first;
    // C bytes keep sed from dropping non-UTF-8 values. sed already blanks a lone CR.
    '  spool_json_escape() { case "$1" in *[!A-Za-z0-9._:/-]*) printf %s "$1" | LC_ALL=C tr \'\\n\' \' \' | LC_ALL=C sed \'s/\\\\/\\\\\\\\/g; s/"/\\\\"/g; s/[[:cntrl:]]/ /g\' ;; *) printf %s "$1" ;; esac; }',
    // A raw line break is legal only between JSON tokens, so folding a pretty-printed payload keeps its meaning.
    "  case \"$payload\" in *'\n'*) spool_payload=$(printf %s \"$payload\" | LC_ALL=C tr '\\n' ' ') ;; *) spool_payload=$payload ;; esac",
    spoolRecordLine,
    '  chmod 600 "$spool_file" 2>/dev/null || :',
    '}'
  ]
}

// Windows searches the worktree before PATH; never give hook payloads to a repo-local executable.
export const WINDOWS_HOOK_STDIN_READER = '"%SystemRoot%\\System32\\more.com"'
export const WINDOWS_HOOK_STDIN_DRAIN_COMMAND = `${WINDOWS_HOOK_STDIN_READER} >nul 2>nul`

// Expand the endpoint path on CALL's second pass so percent signs in the path stay literal.
// Clear any inherited curl config path so a fallback without endpoint.cmd never uses a stale token file.
export const WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND =
  'set "ORCA_AGENT_HOOK_CURL_CONFIG="\r\nif defined ORCA_AGENT_HOOK_ENDPOINT if exist "%ORCA_AGENT_HOOK_ENDPOINT%" call "%%ORCA_AGENT_HOOK_ENDPOINT%%" 2>nul'

const WINDOWS_HOOK_ENDPOINT_VARS = ['ORCA_AGENT_HOOK_PORT', 'ORCA_AGENT_HOOK_TOKEN'] as const

const WINDOWS_HOOK_ENVIRONMENT_VARS = [...WINDOWS_HOOK_ENDPOINT_VARS, ORCA_PANE_ENV] as const

/** Post-endpoint guard for callers that already checked pane identity at script entry. */
export function buildWindowsHookEndpointGuardLines(): string[] {
  return WINDOWS_HOOK_ENDPOINT_VARS.map((name) => `if "%${name}%"=="" exit /b 0`)
}

// Windows callers may leave stdin open outside Orca: guard first; POSIX must capture first to avoid EPIPE.
export function buildWindowsHookEnvironmentGuardLines(): string[] {
  return WINDOWS_HOOK_ENVIRONMENT_VARS.map((name) => `if "%${name}%"=="" exit /b 0`)
}

/** Git Bash on Windows needs default-form variables to pass Grok's static precheck. */
export const WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD = `if ${WINDOWS_HOOK_ENVIRONMENT_VARS.map(
  (name) => `[ -z "\${${name}-}" ]`
).join(' || ')}; then exit 0; fi`

/** Check Orca context before any PowerShell ReadToEnd to avoid hanging on abandoned stdin. */
export const WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD = `if (${WINDOWS_HOOK_ENVIRONMENT_VARS.map(
  (name) => `-not $env:${name}`
).join(' -or ')}) { exit 0 }`
