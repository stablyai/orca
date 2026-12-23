export const SHELL_COMPLETION_SHELLS = ['bash', 'zsh', 'fish', 'powershell'] as const
export type CompletionShell = (typeof SHELL_COMPLETION_SHELLS)[number]

export const COMPLETION_CALLBACK_COMMAND = '__complete'

const COMMAND_NAME_PATTERN = /^[A-Za-z0-9._-]+$/

export function isCompletionShell(value: string): value is CompletionShell {
  return SHELL_COMPLETION_SHELLS.some((shell) => shell === value)
}

export function isCompletionCommandName(value: string): boolean {
  return COMMAND_NAME_PATTERN.test(value)
}

// Orca terminals on Linux put Orca's own `orca` in this directory; the system `orca` may be GNOME's screen reader.
const ORCA_TERMINAL_CLI = '$ORCA_CLI_BIN_DIR/orca'

// The script runs only `commandName` or Orca's own `orca`, so Tab never starts another program called `orca`.
export function renderCompletionScript(shell: CompletionShell, commandName: string): string {
  if (!isCompletionCommandName(commandName)) {
    throw new Error(`Invalid completion command name: ${commandName}`)
  }
  const fn = `_${commandName.replace(/[^A-Za-z0-9_]/g, '_')}_completion`
  switch (shell) {
    case 'bash':
      return bashScript(commandName, fn)
    case 'zsh':
      return zshScript(commandName, fn)
    case 'fish':
      return fishScript(commandName, fn)
    case 'powershell':
      return powershellScript(commandName, fn)
  }
}

function bashScript(name: string, fn: string): string {
  return `# bash completion for ${name}
${fn}() {
  local IFS=$' \\t\\n'
  local line=\${COMP_LINE:0:COMP_POINT} word= quote= inword= c i
  local -a words=()
  # Split like the shell does, so quoted and escaped spaces stay inside a word.
  for ((i = 0; i < \${#line}; i++)); do
    c=\${line:i:1}
    if [[ $quote == "'" ]]; then
      if [[ $c == "'" ]]; then quote=; else word+=$c; fi
    elif [[ $c == '\\' ]]; then
      i=$((i + 1))
      c=\${line:i:1}
      [[ $c == $'\\n' ]] && continue
      [[ $quote == '"' && $c != [\\"\\\\\\$\\\`] ]] && word+='\\'
      word+=$c
      inword=1
    elif [[ $quote == '"' ]]; then
      if [[ $c == '"' ]]; then quote=; else word+=$c; fi
    elif [[ $c == [\\"\\'] ]]; then
      quote=$c
      inword=1
    elif [[ $c == [[:space:]] ]]; then
      [[ -n $inword ]] && words+=("$word")
      word= inword=
    else
      word+=$c
      inword=1
    fi
  done
  words+=("$word")
  local cur=$word out cli=${name}${bashTerminalCli(name)}
  out=$(command "$cli" ${COMPLETION_CALLBACK_COMMAND} "\${words[@]:1}" 2>/dev/null) || return 0

  # Readline replaces only the text after the last word break, so drop what precedes it.
  local trim=""
  if [[ $cur == *[=:]* ]]; then
    trim=\${cur%"\${cur##*[=:]}"}
    [[ $COMP_WORDBREAKS == *"\${trim: -1}"* ]] || trim=""
  fi

  COMPREPLY=()
  local entry value directive=0 longest=0 width
  local -a descs=()
  while IFS= read -r entry; do
    if [[ $entry =~ ^:[0-9]+$ ]]; then
      directive=\${entry#:}
    elif [[ -n $entry ]]; then
      value=\${entry%%$'\\t'*}
      value=\${value#"$trim"}
      COMPREPLY+=("$value")
      if [[ $entry == *$'\\t'* ]]; then descs+=("\${entry#*$'\\t'}"); else descs+=(""); fi
      ((\${#value} > longest)) && longest=\${#value}
    fi
  done <<<"$out"
  ((directive & 1)) && COMPREPLY=()

  # As Cobra does, list several candidates as "value  (description)", aligned and cut to the terminal width.
  # Menu-complete and insert-completions insert every candidate, so they get values only; bash 3.2 has no
  # COMP_TYPE to tell them apart, so it gets values only too.
  if ((\${#COMPREPLY[@]} > 1)) && [[ -n \${COMP_TYPE:-} && $COMP_TYPE != 37 && $COMP_TYPE != 42 ]]; then
    for i in "\${!COMPREPLY[@]}"; do
      [[ -n \${descs[i]} ]] || continue
      value=\${COMPREPLY[i]}
      width=$((\${COLUMNS:-0} - longest - 4))
      if ((width > 8)); then
        printf -v value '%-*s' "$longest" "$value"
      else
        width=$((\${COLUMNS:-0} - \${#value} - 4))
      fi
      ((width > 0)) || continue
      entry=\${descs[i]}
      ((\${#entry} > width)) && entry="\${entry:0:width-1}…"
      COMPREPLY[i]="$value  ($entry)"
    done
  fi

  # An empty reply falls back to readline's filename completion unless the CLI ruled files out.
  if ((\${#COMPREPLY[@]} == 0 && (directive & 5))) && type compopt >/dev/null 2>&1; then
    compopt +o default
  fi
}
complete -o default -F ${fn} ${name}
${name === 'orca' ? '' : `if [[ -n \${ORCA_CLI_BIN_DIR:-} && -x ${ORCA_TERMINAL_CLI} ]]; then\n  complete -o default -F ${fn} orca\nfi\n`}`
}

function bashTerminalCli(name: string): string {
  return name === 'orca'
    ? ''
    : `\n  [[ $1 == orca && -n \${ORCA_CLI_BIN_DIR:-} && -x ${ORCA_TERMINAL_CLI} ]] && cli=${ORCA_TERMINAL_CLI}`
}

function zshScript(name: string, fn: string): string {
  return `#compdef ${name}
# zsh completion for ${name}
${fn}() {
  local out entry directive=0 cli=${name}
  local -a candidates${
    name === 'orca'
      ? ''
      : `
  [[ $words[1] == orca && -n \${ORCA_CLI_BIN_DIR:-} && -x ${ORCA_TERMINAL_CLI} ]] && cli=${ORCA_TERMINAL_CLI}`
  }
  out=$(command "$cli" ${COMPLETION_CALLBACK_COMMAND} "\${(@Q)words[2,CURRENT-1]}" "$PREFIX" 2>/dev/null) || return 1
  for entry in "\${(@f)out}"; do
    if [[ $entry == :<-> ]]; then
      directive=\${entry#:}
    elif [[ $entry == *$'\\t'* ]]; then
      candidates+=("\${\${entry%%$'\\t'*}//:/\\\\:}:\${entry#*$'\\t'}")
    elif [[ -n $entry ]]; then
      candidates+=("\${entry//:/\\\\:}")
    fi
  done
  (( directive & 1 )) && return 1
  if (( \${#candidates} )); then
    _describe -t ${name}-completion '${name}' candidates
    return
  fi
  if (( !(directive & 5) )); then
    compset -P '*='
    _files
  fi
}

if [[ \${zsh_eval_context[-1]} == loadautofunc ]]; then
  ${fn} "$@"
else
  compdef ${fn} ${name}${
    name === 'orca'
      ? ''
      : `
  if [[ -n \${ORCA_CLI_BIN_DIR:-} && -x ${ORCA_TERMINAL_CLI} ]]; then
    compdef ${fn} orca
  fi`
  }
fi
`
}

function fishScript(name: string, fn: string): string {
  return `# fish completion for ${name}
function ${fn}
    # fish 4 deprecates --tokenize in favor of --tokens-expanded, which fish 3 lacks.
    set -l tokens (commandline --current-process --tokens-expanded --cut-at-cursor 2>/dev/null; or commandline --current-process --tokenize --cut-at-cursor)
    set -l current (string replace -r '^["\\']' '' -- (commandline --current-token --cut-at-cursor))
    set -l cli ${name}${
      name === 'orca'
        ? ''
        : `
    if test "$tokens[1]" = orca; and set -q ORCA_CLI_BIN_DIR; and test -x "${ORCA_TERMINAL_CLI}"
        set cli "${ORCA_TERMINAL_CLI}"
    end`
    }
    set -l out (command $cli ${COMPLETION_CALLBACK_COMMAND} $tokens[2..-1] "$current" 2>/dev/null)
    or return
    set -l directive (string replace ':' '' -- $out[-1])
    set -e out[-1]
    if test (math "bitand($directive, 1)") -ne 0
        return
    else if test (count $out) -gt 0
        printf '%s\\n' $out
    else if test (math "bitand($directive, 5)") -eq 0
        set -l prefix (string match -r '^--[^=]*=' -- $current)
        for path in (__fish_complete_path (string replace -r '^--[^=]*=' '' -- $current))
            printf '%s%s\\n' "$prefix" $path
        end
    end
end
complete -c ${name} -f -a '(${fn})'
${
  name === 'orca'
    ? ''
    : `if set -q ORCA_CLI_BIN_DIR; and test -x "${ORCA_TERMINAL_CLI}"
    complete -c orca -f -a '(${fn})'
end
`
}`
}

function powershellScript(name: string, fn: string): string {
  const base = name.replace(/\.(cmd|exe)$/i, '')
  const names = [...new Set([name, base, `${base}.cmd`, `${base}.exe`])]
    .map((candidate) => `'${candidate}'`)
    .join(', ')
  // Kept in a variable, as Cobra does, so an alias can be registered with the same completer.
  const block = `_${fn.replace(/_completion$/, '_completer')}`
  return `# PowerShell completion for ${name}
[scriptblock]$${block} = {
    param($wordToComplete, $commandAst, $cursorPosition)
    $words = @()
    foreach ($element in $commandAst.CommandElements | Select-Object -Skip 1) {
        if ($element.Extent.StartOffset -ge $cursorPosition) { break }
        if ($element.Extent.EndOffset -ge $cursorPosition) { break }
        $words += if ($element -is [System.Management.Automation.Language.StringConstantExpressionAst]) { $element.Value } else { $element.Extent.Text }
    }
    $words += $wordToComplete.Trim([char[]]@("'", '"'))
    # cmd.exe parses a batch file's arguments again, so the words being typed are passed only to a native executable.
    $cli = Get-Command -Name '${base}' -CommandType Application -ErrorAction SilentlyContinue |
        Where-Object { $_.Source -notmatch '\\.(cmd|bat)$' } | Select-Object -First 1
    if (-not $cli) { return }
    # Older PowerShell drops empty native arguments unless quoted.
    $legacy = $PSVersionTable.PSVersion -lt [version]'7.3' -or $PSNativeCommandArgumentPassing -eq 'Legacy'
    if ($legacy) { $words = @($words | ForEach-Object { if ($_ -eq '') { '""' } else { $_ } }) }
    $encoding = [Console]::OutputEncoding
    try {
        [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
        $out = @(& $cli.Source ${COMPLETION_CALLBACK_COMMAND} @words 2>$null)
    } finally {
        [Console]::OutputEncoding = $encoding
    }
    if ($out.Count -eq 0) { return }
    $directive = [int]($out[-1].TrimStart(':'))
    $candidates = @($out | Select-Object -First ($out.Count - 1))
    # An empty string stops path completion; PowerShell before 7.7 also logs it to $Error, as with Cobra.
    $noFiles = $directive -band 5
    $none = if ($noFiles) { '' } else { @() }
    if ($directive -band 1) { return $none }
    if ($candidates.Count -eq 0) {
        if ($noFiles) { return $none }
        $prefix = if ($wordToComplete -match '^--[^=]*=') { $Matches[0] } else { '' }
        [System.Management.Automation.CompletionCompleters]::CompleteFilename($wordToComplete.Substring($prefix.Length)) |
            ForEach-Object { [System.Management.Automation.CompletionResult]::new($prefix + $_.CompletionText, $_.ListItemText, $_.ResultType, $_.ToolTip) }
        return
    }
    foreach ($candidate in $candidates) {
        $value, $description = $candidate -split "\`t", 2
        if (-not $description) { $description = $value }
        [System.Management.Automation.CompletionResult]::new($value, $value, 'ParameterValue', $description)
    }
}
Register-ArgumentCompleter -Native -CommandName ${names} -ScriptBlock $${block}
`
}
