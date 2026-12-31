/** Capture before Orca inserts its managed-script shell. */
export const HOOK_PARENT_CAPTURE = 'ORCA_HOOK_AGENT_PID="${PPID:-}"; export ORCA_HOOK_AGENT_PID; '

const DARWIN_PS_STEP_UP = [
  '    orca_agent_cmdline=$(exec /bin/ps -p "$orca_agent_pid" -o ppid=,args= 2>/dev/null)',
  '    orca_agent_cmdline=${orca_agent_cmdline#"${orca_agent_cmdline%%[! ]*}"}',
  '    orca_agent_ppid=${orca_agent_cmdline%% *}',
  '    orca_agent_cmdline=${orca_agent_cmdline#* }',
  '    orca_agent_cmdline=${orca_agent_cmdline#"${orca_agent_cmdline%%[! ]*}"}',
  // Match the shell on argv[0] only: an agent's prompt in its args can quote this wrapper.
  '    case "${orca_agent_cmdline%% *}" in sh|*/sh|dash|*/dash|bash|*/bash|zsh|*/zsh)',
  '      case "$orca_agent_cmdline" in *ORCA_HOOK_AGENT_PID=*)',
  '        case "$orca_agent_ppid" in ""|0|1|*[!0-9]*) ;; *) orca_agent_pid=$orca_agent_ppid ;; esac ;; esac ;; esac'
]

const DARWIN_PS_LSTART = [
  // Match the host probe's timezone when comparing local-time lstart strings.
  '    orca_agent_start=$(TZ=UTC0 LC_ALL=C exec /bin/ps -p "$orca_agent_pid" -o lstart= 2>/dev/null)',
  '    orca_agent_start=${orca_agent_start#"${orca_agent_start%%[! ]*}"}',
  '    orca_agent_start=${orca_agent_start%"${orca_agent_start##*[! ]}"}',
  '    [ -z "$orca_agent_start" ] || orca_agent_process="{\\"pid\\":$orca_agent_pid,\\"platform\\":\\"darwin\\",\\"startTime\\":\\"$orca_agent_start\\"}"'
]

function buildDarwinPsCapture(agentExecutableGlob?: string): string[] {
  if (!agentExecutableGlob) {
    return [...DARWIN_PS_STEP_UP, ...DARWIN_PS_LSTART]
  }
  return [
    ...DARWIN_PS_STEP_UP,
    // CLAUDE_CODE_SHELL_PREFIX wrappers can sit between $PPID and the agent and hide their args from the shell step-up.
    // The step-up already read argv[0], so an unwrapped agent needs no extra ps.
    `    case "\${orca_agent_cmdline%% *}" in ${agentExecutableGlob}) ;; *)`,
    '      orca_agent_walk_pid=$orca_agent_pid orca_agent_walk_steps=0 orca_agent_matched_pid=',
    '      while [ "$orca_agent_walk_steps" -lt 8 ]; do',
    '        case "$orca_agent_walk_pid" in ""|0|1|*[!0-9]*) break ;; esac',
    '        orca_agent_walk_row=$(exec /bin/ps -p "$orca_agent_walk_pid" -o ppid=,comm= 2>/dev/null)',
    '        orca_agent_walk_row=${orca_agent_walk_row#"${orca_agent_walk_row%%[! ]*}"}',
    '        case "$orca_agent_walk_row" in *" "*) ;; *) break ;; esac',
    '        orca_agent_walk_ppid=${orca_agent_walk_row%% *}',
    '        orca_agent_walk_comm=${orca_agent_walk_row#* }',
    '        orca_agent_walk_comm=${orca_agent_walk_comm#"${orca_agent_walk_comm%%[! ]*}"}',
    `        case "$orca_agent_walk_comm" in ${agentExecutableGlob}) orca_agent_matched_pid=$orca_agent_walk_pid; break ;; esac`,
    '        orca_agent_walk_pid=$orca_agent_walk_ppid',
    '        orca_agent_walk_steps=$((orca_agent_walk_steps + 1))',
    '      done',
    '      [ -z "$orca_agent_matched_pid" ] || orca_agent_pid=$orca_agent_matched_pid',
    '    esac',
    ...DARWIN_PS_LSTART
  ]
}

/** Linux reads /proc; macOS needs ps. With `reuseOnToolEvents`, a tool event (`orca_hook_tool_event`, set by
 *  the hook script) takes the pane's last ps answer for the same PID and launch; every other event asks ps
 *  again (Claude sends SessionStart first and Antigravity sends PreInvocation first), so a reused PID never
 *  inherits an old answer. Needs `buildPosixHookMetadataCacheLines` first. */
export function buildHookProcessCapture(
  options: {
    reuseOnToolEvents?: boolean
    createCacheFile?: boolean
    agentExecutableGlob?: string
  } = {}
): string[] {
  const darwinPs = buildDarwinPsCapture(options.agentExecutableGlob)
  const writeGuard = options.createCacheFile
    ? '[ -z "$orca_agent_cache" ] || { [ ! -f "$orca_agent_cache" ] && [ -z "$orca_agent_record" ]; }'
    : '[ ! -f "$orca_agent_cache" ]'
  const darwin = options.reuseOnToolEvents
    ? [
        '    orca_agent_cache= orca_agent_cached= orca_agent_header= orca_agent_key="$orca_agent_pid ${#ORCA_AGENT_LAUNCH_TOKEN}:${ORCA_AGENT_LAUNCH_TOKEN:-}"',
        // The pane's header cache file holds the record as its second line.
        '    if orca_hook_cache_file; then',
        '      orca_agent_cache=$orca_hook_cache_path',
        '      orca_hook_cache_read',
        '      orca_agent_header=$orca_hook_cache_line orca_agent_cached=$orca_hook_cache_agent',
        '    fi',
        `    case "\${orca_hook_tool_event:-}:$orca_agent_cached" in "1:$orca_agent_key {\\"pid\\":$orca_agent_pid,\\"platform\\":\\"darwin\\",\\"startTime\\":\\""?*'"}') orca_agent_process=\${orca_agent_cached#"$orca_agent_key "} ;; esac`,
        '    if [ -z "$orca_agent_process" ]; then',
        ...darwinPs.map((line) => `  ${line}`),
        // Only the hook's own caller (an unwrapped shell's PID is new on every run), and never over another
        // live agent sharing the pane, which would evict it on every switch.
        '      orca_agent_owner=${orca_agent_cached%% *}',
        '      case "$orca_agent_owner" in ""|*[!0-9]*|"$orca_agent_pid") ;; *) ! kill -0 "$orca_agent_owner" 2>/dev/null || orca_agent_cache= ;; esac',
        // A failed ps empties the record, so a later tool event can't reuse another process's answer.
        '      orca_agent_record=${orca_agent_process:+"$orca_agent_key $orca_agent_process"}',
        `      ${writeGuard} || [ "$orca_agent_pid" != "\${ORCA_HOOK_AGENT_PID:-}" ] || [ "$orca_agent_cached" = "$orca_agent_record" ] || orca_hook_cache_write "$orca_agent_cache" "$orca_agent_header" "$orca_agent_record"`,
        '    fi'
      ]
    : darwinPs
  return [
    'orca_agent_process= orca_agent_pid="${ORCA_HOOK_AGENT_PID:-}"',
    // Field 2 after the command name is ppid; field 20 is the start time in clock ticks since boot.
    'orca_agent_stat_fields() { orca_agent_ppid=${2-}; orca_agent_start=${20-}; }',
    '[ -z "${ORCA_PANE_KEY:-}" ] || case "$orca_agent_pid" in ""|*[!0-9]*) ;; *)',
    '  if [ -r "/proc/$orca_agent_pid/stat" ]; then',
    '    orca_agent_stat= orca_agent_line= orca_agent_boot= orca_agent_start= orca_agent_ppid= orca_agent_cmdline=',
    // Read to EOF: a command name may contain a newline, and the strip below takes the last ") ".
    '    while IFS= read -r orca_agent_line || [ -n "$orca_agent_line" ]; do orca_agent_stat="$orca_agent_stat$orca_agent_line "; orca_agent_line=; done 2>/dev/null < "/proc/$orca_agent_pid/stat"',
    '    orca_agent_stat_fields ${orca_agent_stat##*) }',
    // agy runs hooks via `sh -c`; a shell that forks for it leaves $PPID on that short-lived wrapper.
    '    case "${orca_agent_stat%%) *}" in *" (sh"|*" (dash"|*" (bash"|*" (zsh")',
    '      while IFS= read -r orca_agent_line || [ -n "$orca_agent_line" ]; do orca_agent_cmdline="$orca_agent_cmdline$orca_agent_line "; orca_agent_line=; done 2>/dev/null < "/proc/$orca_agent_pid/cmdline"',
    '      case "$orca_agent_cmdline" in *ORCA_HOOK_AGENT_PID=*)',
    '        case "$orca_agent_ppid" in ""|0|1|*[!0-9]*) ;; *)',
    '          if [ -r "/proc/$orca_agent_ppid/stat" ]; then',
    '            orca_agent_pid=$orca_agent_ppid orca_agent_stat= orca_agent_line= orca_agent_start=',
    '            while IFS= read -r orca_agent_line || [ -n "$orca_agent_line" ]; do orca_agent_stat="$orca_agent_stat$orca_agent_line "; orca_agent_line=; done 2>/dev/null < "/proc/$orca_agent_pid/stat"',
    '            orca_agent_stat_fields ${orca_agent_stat##*) }',
    '          fi ;; esac ;; esac ;; esac',
    '    IFS= read -r orca_agent_boot 2>/dev/null < /proc/sys/kernel/random/boot_id',
    // A sandbox's own PID namespace numbers this PID, so the host must not look it up. Only the root
    // namespace has kthreadd as PID 2; seeing it and this shell's own PID there saves the readlink fork.
    '    orca_agent_ns= orca_agent_kthreadd= orca_agent_self=',
    '    IFS= read -r orca_agent_kthreadd 2>/dev/null < /proc/2/comm',
    '    IFS=" " read -r orca_agent_self orca_agent_line 2>/dev/null < /proc/self/stat',
    '    [ "$orca_agent_kthreadd $orca_agent_self" = "kthreadd $$" ] || orca_agent_ns=$(readlink /proc/self/ns/pid 2>/dev/null)',
    '    case "$orca_agent_ns" in "pid:["*"]") orca_agent_ns=",\\"pidNamespace\\":\\"$orca_agent_ns\\"" ;; *) orca_agent_ns= ;; esac',
    '    case "$orca_agent_start" in ""|*[!0-9]*) ;; *)',
    '      [ -z "$orca_agent_boot" ] || orca_agent_process="{\\"pid\\":$orca_agent_pid,\\"platform\\":\\"linux\\",\\"startTime\\":\\"$orca_agent_boot:$orca_agent_start\\"$orca_agent_ns}" ;; esac',
    // Bash sets OSTYPE on macOS; other shells still ask uname.
    '  elif case "${OSTYPE-}" in darwin*) ;; *) [ "$(uname -s 2>/dev/null)" = Darwin ] ;; esac; then',
    ...darwin,
    '  fi ;;',
    'esac',
    ...buildHookTmuxPaneCapture()
  ]
}

/** A tmux pane's own server, socket and pane id: a hook from inside tmux names a conversation its
 *  server, not the Orca pane, keeps alive; also a lookup hint for the host's attachment check. */
export function buildHookTmuxPaneCapture(): string[] {
  return [
    'orca_tmux_pane=',
    'case "${TMUX_PANE:-}" in %[0-9]*) [ -z "${TMUX:-}" ] || orca_tmux_pane="$TMUX_PANE ${TMUX%,*,*}" ;; esac',
    '[ "$orca_tmux_pane" != "${ORCA_INHERITED_TMUX:-}" ] || orca_tmux_pane='
  ]
}
