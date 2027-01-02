import { getPowerShellOmpShellWrapper } from './omp-shell-wrapper'
import { MANAGED_DATA_ACCOUNT_POWERSHELL_RESTORE } from '#shared/shell/launch/agents/managed-data-account-shell'
import { getPowerShellAgentWrappers } from '#shared/shell/launch/agents/powershell-agent-wrappers'

// Inline scripts work under Restricted/AllSigned policies that block dot-sourced files.
// EncodedCommand preserves quoting for appended cwd/startup commands; AMSI and script logging still decode it.
const POWERSHELL_OSC133_BOOTSTRAP = `# Orca OSC 133 shell integration for PowerShell.
# Profiles have already loaded normally by the time -EncodedCommand runs.
# Restore managed ownership before the shell-integration compatibility guard.
if ($env:ORCA_OPENCODE_CONFIG_DIR) { $env:OPENCODE_CONFIG_DIR = $env:ORCA_OPENCODE_CONFIG_DIR }
${MANAGED_DATA_ACCOUNT_POWERSHELL_RESTORE}
if ($env:ORCA_MIMOCODE_CONFIG_DIR) { $env:MIMOCODE_CONFIG_DIR = $env:ORCA_MIMOCODE_CONFIG_DIR }
if ($env:ORCA_CODEX_HOME) { $env:CODEX_HOME = $env:ORCA_CODEX_HOME }

if ($ExecutionContext.SessionState.LanguageMode -eq "FullLanguage" -and
    ((-not (Test-Path variable:global:__OrcaOsc133State)) -or
     $null -eq $Global:__OrcaOsc133State.OriginalPrompt)) {
    # Wrap the user's final prompt/readline state; do not source profiles here.

    # Preserve Windows CJK output by keeping ConPTY on UTF-8 without bypassing
    # profile loading or execution-policy checks.
    try {
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new()
        [Console]::InputEncoding = [Text.UTF8Encoding]::new()
        $OutputEncoding = [Console]::OutputEncoding
    } catch { Write-Error $_ -ea Continue }

${getPowerShellOmpShellWrapper()}
${getPowerShellAgentWrappers()}

    & {
    $__os = $Global:__OrcaOsc133State = @{
        OriginalPrompt = $function:prompt
        OriginalReadLine = $function:PSConsoleHostReadLine
        HasSeenPrompt = $false
        HasPSReadLine = $null -ne (Get-Module -Name PSReadLine)
        Esc = [char]27
        Bel = [char]7
    }

    function Global:prompt {
        # Capture FIRST; any other expression can clobber PowerShell's success bit.
        $__oe = [int](!$global:?)
        Set-StrictMode -Off
        # Windows wrappers end in a successful assignment even when the agent crashed.
        $__od = if ($Global:__ox -and $env:OS -eq 'Windows_NT') { $__ox } else { $__oe }
        $Global:__ox = 0
        $__oo = $Global:__OrcaOsc133State
        $__or = ""

        if ($PWD.Provider.Name -eq 'FileSystem') {
            $__op = $PWD.ProviderPath
            if ([IO.Path]::DirectorySeparatorChar -eq [char]92) {
                $__op = $__op.Replace([char]92, [char]47)
                $__op = $__op -replace '^//[?.]/UNC/', '//' -replace '^//[?.]/(?=[A-Za-z]:/)', ''
            }
            if ($__op -match '^[A-Za-z]:/') { $__op = '/' + $__op }
            $__op = ($__op.Split('/') | ForEach-Object { [Uri]::EscapeDataString($_) }) -join '/'
            $__or += "$($__oo.Esc)]7;file://localhost$__op$($__oo.Bel)"
        }

        # Emit D from prompt, not readline state. Some profile setups bypass
        # PSConsoleHostReadLine; the consumer only needs completion.
        if ($__oo.HasSeenPrompt) {
            $__or += "$($__oo.Esc)]133;D;$__od$($__oo.Bel)"
        }
        $__oo.HasSeenPrompt = $true

        $__or += "$($__oo.Esc)]133;A$($__oo.Bel)"
        # Preserve the previous success/failure value for prompts that inspect it.
        if ($__oe -ne 0) { Write-Error "failure" -ea ignore }
        $__or += $__oo.OriginalPrompt.Invoke()
        $__or += "$($__oo.Esc)]133;B$($__oo.Bel)"
        $__or
    }

    # Local ConPTY delivers real Alt+Left/Right (#29177) and maps Shift+Enter's ESC+CR to Alt+Enter; mirror missing chords.
    if ($__os.HasPSReadLine) {
        $bound = Get-PSReadLineKeyHandler -Bound -ea 0
        foreach ($pair in ('Alt+LeftArrow', 'Alt+b'), ('Alt+RightArrow', 'Alt+f'), ('Alt+Enter', 'Shift+Enter')) {
            $source = $bound | Where-Object Key -ceq $pair[1] | Select-Object -First 1
            if ($source -and -not ($bound | Where-Object Key -eq $pair[0])) {
                try { Set-PSReadLineKeyHandler -Chord $pair[0] -Function $source.Function } catch {}
            }
        }
    }

    if ($__os.HasPSReadLine -and $null -ne $__os.OriginalReadLine) {
        function Global:PSConsoleHostReadLine {
            # Invoke FIRST; an assignment before it resets the $? that PSReadLine reports to predictors.
            $__oc = $Global:__OrcaOsc133State.OriginalReadLine.Invoke()
            $__oo = $Global:__OrcaOsc133State
            [Console]::Write("$($__oo.Esc)]133;C$($__oo.Bel)")
            return $__oc
        }
    }
    }
}
`

// Strip comments, blank lines, indentation and line breaks inside braces to leave command-line space for appended startup commands (no multi-line strings).
const POWERSHELL_OSC133_BOOTSTRAP_PAYLOAD = POWERSHELL_OSC133_BOOTSTRAP.replace(
  /^[ \t]*(?:#.*)?\n/gm,
  ''
)
  .replace(/^[ \t]+/gm, '')
  .replace(/^(\$[\w:]+) = /gm, '$1=')
  .replace(/^(if|elseif|foreach|while|switch) \(/gm, '$1(')
  .replace(/^try \{$/gm, 'try{')
  .replace(/^\} catch \{/gm, '}catch{')
  .replace(/\) \{$/gm, '){')
  .replace(/\) \{ /g, '){')
  .replace(/ \}$/gm, '}')
  .replace(/^\} else \{$/gm, '}else{')
  .replace(/^\} elseif \(/gm, '}elseif(')
  .replace(/(?<=\{)\n|\n(?=\})/g, '')

export function getPowerShellOsc133Bootstrap(): string {
  return POWERSHELL_OSC133_BOOTSTRAP_PAYLOAD
}

// Startup commands run before the first prompt, which suppresses 133;D; mark them like typed commands.
export function getPowerShellOsc133StartupCommandMark(): string {
  return 'if (Test-Path variable:global:__OrcaOsc133State) { [Console]::Write("$([char]27)]133;C$([char]7)"); $Global:__OrcaOsc133State.HasSeenPrompt = $true }'
}

export function isPowerShellExecutableName(shellName: string): boolean {
  const normalized = shellName.toLowerCase()
  return (
    normalized === 'pwsh' ||
    normalized === 'pwsh.exe' ||
    normalized === 'powershell' ||
    normalized === 'powershell.exe'
  )
}
