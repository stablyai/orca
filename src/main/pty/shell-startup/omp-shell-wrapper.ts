// Typed OMP needs Orca's status extension explicitly; preserve PI_CODING_AGENT_DIR as the user's mutable auth/config/session home.

const OMP_SUBCOMMANDS = [
  '__complete',
  'acp',
  'agents',
  'auth-broker',
  'auth-gateway',
  'bench',
  'commit',
  'completions',
  'config',
  'dry-balance',
  'gallery',
  'grep',
  'grievances',
  'install',
  'join',
  'models',
  'plugin',
  'read',
  'say',
  'search',
  'setup',
  'shell',
  'ssh',
  'stats',
  'tiny-models',
  'token',
  'ttsr',
  'update',
  'usage',
  'worktree',
  'q',
  'wt'
] as const

export function getPosixOmpShellWrapper(): string {
  const subcommands = OMP_SUBCOMMANDS.map((value) => `'${value}'`).join('|')
  return `# Why: OMP does not auto-load Orca's managed status extension; wrap only
# interactive launch invocations so subcommands such as \`omp config\` keep
# their normal argv shape.
__orca_omp_should_skip_extension() {
  case "\${1:-}" in
    'help'|'--help'|'-h'|'--version'|'-v') return 0 ;;
    ${subcommands}) return 0 ;;
  esac
  return 1
}
__orca_omp_cwd_is_usable() {
  local __orca_physical_cwd
  [[ -x . ]] || return 1
  if [[ -n "\${PWD:-}" && -d "\${PWD:-}" ]]; then
    [[ "\${PWD}" -ef . ]]
  else
    # Why compare the path: shell builtins can print a cached path for a deleted cwd.
    __orca_physical_cwd="$(builtin pwd -P 2>/dev/null)" || return 1
    [[ -d "$__orca_physical_cwd" && "$__orca_physical_cwd" -ef . ]]
  fi
}
__orca_omp_exec() {
  if [[ "\${OSTYPE:-}" == darwin* ]]; then
    # Why only omp: macOS gives it Orca's Dock icon, but Claude Code needs the ID to recognize its terminal (#21768).
    # Why exec: macOS bash would stay the foreground process instead of omp. The last command keeps
    # the shell's own not-found message, which automations read; an alias would hide that omp is missing.
    ( unset -f omp; unalias omp 2>/dev/null || :; unset __CFBundleIdentifier; command -v omp >/dev/null && exec omp "$@"; command omp "$@" )
  else
    command omp "$@"
  fi
}
__orca_omp_invoke() {
  local __orca_use_extension="$1"
  shift
  if [[ $__orca_use_extension -eq 1 && -n "\${ORCA_OMP_STATUS_EXTENSION:-}" && -f "\${ORCA_OMP_STATUS_EXTENSION}" ]]; then
    if [[ "\${1:-}" == "launch" ]]; then
      shift
      __orca_omp_exec launch --extension "\${ORCA_OMP_STATUS_EXTENSION}" "$@"
    else
      __orca_omp_exec --extension "\${ORCA_OMP_STATUS_EXTENSION}" "$@"
    fi
  else
    __orca_omp_exec "$@"
  fi
}
__orca_omp() {
  local __orca_use_extension=1
  __orca_omp_should_skip_extension "\${1:-}" && __orca_use_extension=0
  if ! __orca_omp_cwd_is_usable; then
    local __orca_logical_cwd="\${PWD:-\${ORCA_WORKTREE_PATH:-\${ORCA_ROOT_PATH:-}}}"
    # Why: a restored shell can retain the deleted directory inode after its path is recreated.
    (
      if [[ -z "$__orca_logical_cwd" ]]; then
        printf 'Orca: OMP cannot start because no terminal working directory is available. Open a new terminal in an existing directory.\\n' >&2
        return 1
      fi
      if ! builtin cd -P -- "$__orca_logical_cwd" 2>/dev/null; then
        printf 'Orca: OMP cannot access the terminal working directory "%s". Open a new terminal in an existing directory.\\n' "$__orca_logical_cwd" >&2
        return 1
      fi
      __orca_omp_invoke "$__orca_use_extension" "$@"
    )
  else
    __orca_omp_invoke "$__orca_use_extension" "$@"
  fi
}
if [[ -n "\${ORCA_OMP_STATUS_EXTENSION:-}" ]]; then
  # Why the function reserved word: it suppresses alias expansion of the name, which
  # an \`alias omp\` otherwise rewrites at parse time, aborting the rest of the file.
  function omp { __orca_omp "$@"; }
fi
`
}

/**
 * Compact: shares the pane's command line with the startup command (powershell-osc133-bootstrap.ts).
 * A batch file ends its arguments at the first newline, so a multi-line prompt goes straight to the
 * Bun entry point that npm's `omp.cmd` wraps, or is refused.
 */
export function getPowerShellOmpShellWrapper(): string {
  const skip = ['help', '--help', '-h', '--version', '-v', ...OMP_SUBCOMMANDS].join(' ')
  return `# Why: OMP does not auto-load Orca's managed status extension; wrap only
# interactive launch invocations so subcommands such as \`omp config\` keep
# their normal argv shape.
if ($env:ORCA_OMP_STATUS_EXTENSION -or -not (Test-Path Function:omp)) {
    function Global:omp {
        Set-StrictMode -Off
        $ext = $env:ORCA_OMP_STATUS_EXTENSION
        $exe = @(Get-Command omp -Type Application,ExternalScript -ea 0)[0].Source
        $argv = $args
        if ('${skip}'.Split(' ') -notcontains $args[0] -and [IO.File]::Exists($ext)) {
            $argv = '--extension', $ext + $args
            if ($args[0] -eq 'launch') { $argv[0], $argv[1], $argv[2] = 'launch', '--extension', $ext }
        }
        if ($args -match '[\\r\\n]') {
            if ($exe -match '\\.(bat|cmd)$') {
                $dir = Split-Path $exe
                $exe = if ([IO.File]::ReadAllText($exe) -match 'dp0%?\\\\([^"]*@oh-my-pi\\\\[^"]+)"' -and
                    [IO.File]::Exists(($js = "$dir/$($Matches[1])"))) {
                    @(Get-Command "$dir/bun.exe", bun.exe, "$dir/node_modules/bun/bin/bun.exe" -Type Application -ea 0)[0].Source
                }
                $argv = @($js) + $argv
            }
        }
        if ($exe) {
            $argv = @(__OrcaEscapeNativeArgs $exe $argv)
            # Why: a native command inside a function does not receive the function's pipeline input automatically.
            if ($MyInvocation.ExpectingInput) { $input | & $exe @argv } else { & $exe @argv }
        } else {
            $global:LASTEXITCODE = 127
            Write-Error "omp not found, or its batch file cuts multi-line prompts"
        }
    }
}
`
}
