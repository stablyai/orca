import { encodePowerShellCommand } from '../../../shared/shell/launch/powershell-command-encoding'
import { getPowerShellOmpShellWrapper } from './omp-shell-wrapper'
import { MANAGED_DATA_ACCOUNT_POWERSHELL_RESTORE } from '../../../shared/shell/launch/agents/managed-data-account-shell'
import { getPowerShellAgentWrappers } from '../../../shared/shell/launch/agents/powershell-agent-wrappers'

// Inline scripts work under Restricted/AllSigned policies that block dot-sourced files.
// EncodedCommand preserves quoting for appended cwd/startup commands; AMSI and script logging still decode it.
function buildBootstrap(ready: boolean): string {
  const script = `# Orca OSC 133 shell integration for PowerShell.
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
        [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
        [Console]::InputEncoding = [System.Text.UTF8Encoding]::new()
        $OutputEncoding = [Console]::OutputEncoding
    } catch { Write-Error $_ -ErrorAction Continue }

${getPowerShellOmpShellWrapper()}
${getPowerShellAgentWrappers()}

    $Global:__OrcaOsc133State = @{
        OriginalPrompt = $function:prompt
        OriginalReadLine = $function:PSConsoleHostReadLine
        HasSeenPrompt = $false
        HasPSReadLine = $null -ne (Get-Module -Name PSReadLine)
        Esc = [char]27
        Bel = [char]7
    }

    function Global:prompt {
        # Capture FIRST; any other expression can clobber PowerShell's success bit.
        $fakeExitCode = [int](!$global:?)
        Set-StrictMode -Off
        $result = ""

        if ($PWD.Provider.Name -eq 'FileSystem') {
            $cwdPath = $PWD.ProviderPath
            if ([System.IO.Path]::DirectorySeparatorChar -eq [char]92) {
                $cwdPath = $cwdPath.Replace([char]92, [char]47)
                $cwdPath = $cwdPath -replace '^//[?.]/UNC/', '//' -replace '^//[?.]/(?=[A-Za-z]:/)', ''
            }
            if ($cwdPath -match '^[A-Za-z]:/') { $cwdPath = '/' + $cwdPath }
            $cwdPath = ($cwdPath.Split('/') | ForEach-Object { [System.Uri]::EscapeDataString($_) }) -join '/'
            $result += "$($Global:__OrcaOsc133State.Esc)]7;file://localhost$cwdPath$($Global:__OrcaOsc133State.Bel)"
        }

        # Emit D from prompt, not readline state. Some profile setups bypass
        # PSConsoleHostReadLine; the consumer only needs completion.
        if ($Global:__OrcaOsc133State.HasSeenPrompt) {
            $result += "$($Global:__OrcaOsc133State.Esc)]133;D;$fakeExitCode$($Global:__OrcaOsc133State.Bel)"
        }${ready ? ' else { $result += "$($Global:__OrcaOsc133State.Esc)]777;orca-shell-ready$($Global:__OrcaOsc133State.Bel)" }' : ''}
        $Global:__OrcaOsc133State.HasSeenPrompt = $true

        $result += "$($Global:__OrcaOsc133State.Esc)]133;A$($Global:__OrcaOsc133State.Bel)"
        # Preserve the previous success/failure value for prompts that inspect it.
        if ($fakeExitCode -ne 0) { Write-Error "failure" -ea ignore }
        $result += $Global:__OrcaOsc133State.OriginalPrompt.Invoke()
        $result += "$($Global:__OrcaOsc133State.Esc)]133;B$($Global:__OrcaOsc133State.Bel)"
        $result
    }

    # Local ConPTY delivers real Alt+Left/Right (#29177) and maps Shift+Enter's ESC+CR to Alt+Enter; mirror missing chords.
    if ($Global:__OrcaOsc133State.HasPSReadLine) {
        & {
            $bound = Get-PSReadLineKeyHandler -Bound -ErrorAction SilentlyContinue
            foreach ($pair in ('Alt+LeftArrow', 'Alt+b'), ('Alt+RightArrow', 'Alt+f'), ('Alt+Enter', 'Shift+Enter')) {
                $source = $bound | Where-Object Key -ceq $pair[1] | Select-Object -First 1
                if ($source -and -not ($bound | Where-Object Key -eq $pair[0])) {
                    try { Set-PSReadLineKeyHandler -Chord $pair[0] -Function $source.Function } catch {}
                }
            }
        }
    }

    if ($Global:__OrcaOsc133State.HasPSReadLine -and
        $null -ne $Global:__OrcaOsc133State.OriginalReadLine) {
        function Global:PSConsoleHostReadLine {
            $commandLine = $Global:__OrcaOsc133State.OriginalReadLine.Invoke()
            [Console]::Write("$($Global:__OrcaOsc133State.Esc)]133;C$($Global:__OrcaOsc133State.Bel)")
            return $commandLine
        }
    }
}
`

  // Strip comments and indentation to leave command-line space for appended startup commands (no multi-line strings).
  return script.replace(/^[ \t]*#.*\n/gm, '').replace(/^[ \t]+/gm, '')
}

const bootstrap = buildBootstrap(false)
export function getPowerShellOsc133Bootstrap(): string {
  return bootstrap
}

/** Unix pwsh reads stdin for a cursor report before its first prompt. Windows delivers commands in argv. */
export function powerShellLaunchConfig(waitForPrompt: boolean): {
  args: string[]
  env: Record<string, string>
  supportsReadyMarker: boolean
} {
  const supportsReadyMarker = process.platform !== 'win32' && waitForPrompt
  const script = supportsReadyMarker ? buildBootstrap(true) : bootstrap
  return {
    args: ['-NoLogo', '-NoExit', '-EncodedCommand', encodePowerShellCommand(script)],
    env: {},
    supportsReadyMarker
  }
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
