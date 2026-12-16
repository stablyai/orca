import { buildPosixStartupSuccessCommand } from './posix-startup-success-command'
import { quotePosixShellUnlessPlainNoAt } from '../../shell/launch/shell-argument-quoting'
import { encodePowerShellCommand } from '../../shell/launch/powershell-command-encoding'
import { getPosixCodexShellLaunchPreflight } from '../../shell/launch/agents/codex-shell-function'
import { getPosixClaudeShellFunction } from '../../shell/launch/agents/claude-shell-function'
import { getPowerShellAgentWrappers } from '../../shell/launch/agents/powershell-agent-wrappers'
import {
  nativeWindowsPathToPosixShellPath,
  resolveSetupRunnerCommand,
  type SetupRunnerCommandPlatform,
  type SetupRunnerShell
} from './setup-runner-command'
import { createNonSecureContextUuid } from '../../identifiers/non-secure-context-uuid'
import { quotePowerShellLiteral } from '../../shell/launch/powershell-native-argument'
import { setupCompletionMarkerPrefix } from './setup-completion-marker'

export const SETUP_AGENT_WAIT_TIMEOUT_SECONDS = 2 * 60 * 60
export const SETUP_WAIT_MESSAGE = 'Waiting for setup to finish before starting agent...'
export const SETUP_COMPLETE_MESSAGE = 'Setup finished; starting agent.'
export const SETUP_FAILED_MESSAGE_PREFIX = 'Setup failed (exit '
export const SETUP_WAIT_TIMEOUT_MESSAGE = 'Timed out waiting for setup before starting agent.'
export const SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV = 'ORCA_SEQUENCED_STARTUP_COMMAND'
export const SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV = 'ORCA_SEQUENCED_STARTUP_SCRIPT'
export const SETUP_AGENT_SEQUENCE_SETUP_SCRIPT_ENV = 'ORCA_SEQUENCED_SETUP_SCRIPT'
// Numbered env pairs keep paths as data, including spaces, quotes and newlines.
export const SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV = 'ORCA_SEQUENCED_CODEX_PROFILE_FILE'
const changedProfile = `${SETUP_FAILED_MESSAGE_PREFIX}1). Codex profile missing, unreadable or stale after setup. Orca stopped the launch:`
const posixProfileRecheck = [
  `for ((i=0; ; i++)); do key=${SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV}_$i; sourceKey=${SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV}_SOURCE_$i;`,
  'file="${!key-}"; original="${!sourceKey-}"; [ -n "$file" ] || break;',
  'if [ ! -f "$file" ] || [ ! -r "$file" ] || { [ -n "$original" ] && { [ ! -f "$original" ] || ! cmp -s "$file" "$original"; }; }; then',
  `echo '${changedProfile}' "$file" >&2; exit 1; fi; done;`
].join(' ')
// Keep this in the env script so the encoded gate stays under the pane's command-line budget.
const POWERSHELL_CODEX_PROFILE_RECHECK = `for ($i = 0; ; $i++) {
  $file = [Environment]::GetEnvironmentVariable("${SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV}_$i")
  if (!$file) { break }; $original = [Environment]::GetEnvironmentVariable("${SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV}_SOURCE_$i")
  try { if (Test-Path -LiteralPath $file -PathType Leaf -ErrorAction Stop) {
      if (!$original -or ((Get-FileHash -LiteralPath $file -ErrorAction Stop).Hash -eq (Get-FileHash -LiteralPath $original -ErrorAction Stop).Hash)) { continue }
    }
  } catch { [Console]::Error.WriteLine($_.Exception.Message) }
  [Console]::Error.WriteLine('${changedProfile} ' + $file); exit 1
}
`

const posixStartupCommand = `bash -c 'eval "$${SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV}"'`
const sequenceGate = 'ORCA_SEQUENCED_GATE'

export function matchesSetupAgentGate(
  env: Record<string, string>,
  command: string | undefined,
  windows: boolean
): boolean {
  try {
    const gate: unknown = JSON.parse(env[sequenceGate])
    if (!Array.isArray(gate) || gate.length !== 3) {
      return false
    }
    const [marker, nonce, timeout] = gate
    if (typeof marker !== 'string' || typeof nonce !== 'string' || !Number.isFinite(timeout)) {
      return false
    }
    const script = env[SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV]
    return windows
      ? command === buildWindowsStartupCommand(marker, nonce, timeout) &&
          script === POWERSHELL_CODEX_PROFILE_RECHECK + getPowerShellAgentWrappers()
      : command === posixStartupCommand &&
          script ===
            buildPosixStartupScript(
              env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV],
              marker,
              nonce,
              timeout
            )
  } catch {
    return false
  }
}

export type SequencedSetupAgentCommands = {
  setupCommand: string
  setupEnv?: Record<string, string>
  startupCommand: string
  startupEnv?: Record<string, string>
}

export function resolveSetupAgentSequenceLaunchCommand(
  env: Record<string, string | undefined>,
  fallbackCommand: string | undefined
): string | undefined {
  const sequencedStartup = env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]?.trim()
  return sequencedStartup || fallbackCommand
}

export function createSetupAgentSequenceNonce(): string {
  return createNonSecureContextUuid()
}

export function createSequencedSetupAgentCommands(args: {
  runnerScriptPath: string
  startupCommand: string
  platform: SetupRunnerCommandPlatform
  shell?: SetupRunnerShell
  nonce?: string
  waitTimeoutSeconds?: number
  /** Setup also prints its completion line, so the runtime sees it finish (`isSetupTerminalRunning`). */
  completionToken?: string
}): SequencedSetupAgentCommands {
  const nonce = args.nonce ?? createSetupAgentSequenceNonce()
  const resolution = resolveSetupRunnerCommand(args.runnerScriptPath, args.platform, args.shell)
  // startupCommand is already quoted for the pane: Git Bash needs a bash gate even for batch runners,
  // which still launch through resolution.command. PowerShell cannot parse the POSIX escaping.
  const posixGateForWindowsRunner = resolution.shell === 'windows' && args.shell?.family === 'posix'
  const markerBasePath = posixGateForWindowsRunner
    ? nativeWindowsPathToPosixShellPath(resolution.runnerScriptPathForShell)
    : resolution.runnerScriptPathForShell
  // Use distinct markers for overlapping launches of one setup runner.
  const markerPath = `${markerBasePath}.${nonce}.done`
  const waitTimeoutSeconds = args.waitTimeoutSeconds ?? SETUP_AGENT_WAIT_TIMEOUT_SECONDS

  if (resolution.shell === 'windows' && !posixGateForWindowsRunner) {
    return {
      setupCommand: buildWindowsSetupCommand(
        resolution.runnerScriptPathForShell,
        markerPath,
        nonce,
        args.completionToken
      ),
      startupCommand: buildWindowsStartupCommand(markerPath, nonce, waitTimeoutSeconds),
      startupEnv: {
        [sequenceGate]: JSON.stringify([markerPath, nonce, waitTimeoutSeconds]),
        [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: args.startupCommand,
        // Why env: inlined, the wrappers push the encoded gate past the pane's command-line budget.
        [SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV]:
          POWERSHELL_CODEX_PROFILE_RECHECK + getPowerShellAgentWrappers()
      }
    }
  }

  const startupScript = buildPosixStartupScript(
    args.startupCommand,
    markerPath,
    nonce,
    waitTimeoutSeconds
  )
  return {
    // Why: long worktree paths can push typed wrappers past a PTY's canonical input cap and drop their submit byte.
    // Not -l: /etc/profile reorders PATH, and the agent must see what setup installed.
    setupCommand: `bash -c 'eval "\${${SETUP_AGENT_SEQUENCE_SETUP_SCRIPT_ENV}:?missing}"'`,
    setupEnv: {
      [SETUP_AGENT_SEQUENCE_SETUP_SCRIPT_ENV]: buildPosixSetupScript(
        resolution.command,
        markerPath,
        nonce,
        args.completionToken
      )
    },
    startupCommand: posixStartupCommand,
    startupEnv: {
      [sequenceGate]: JSON.stringify([markerPath, nonce, waitTimeoutSeconds]),
      [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: args.startupCommand,
      [SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV]: startupScript
    }
  }
}

function buildPosixSetupScript(
  setupCommand: string,
  markerPath: string,
  nonce: string,
  completionToken?: string
): string {
  const marker = quotePosixShellUnlessPlainNoAt(markerPath)
  const tmp = quotePosixShellUnlessPlainNoAt(`${markerPath}.tmp`)
  const nonceValue = quotePosixShellUnlessPlainNoAt(nonce)

  return [
    `rm -f ${marker} ${tmp} 2>/dev/null`,
    setupCommand,
    'status=$?',
    `printf '%s:%s\\n' ${nonceValue} "$status" > ${tmp}`,
    `mv -f ${tmp} ${marker}`,
    ...(completionToken
      ? [
          `printf '\\n%s%s\\n' ${quotePosixShellUnlessPlainNoAt(setupCompletionMarkerPrefix(completionToken))} "$status"`
        ]
      : []),
    'exit "$status"'
  ].join('; ')
}

function buildPosixStartupScript(
  startupCommand: string,
  markerPath: string,
  nonce: string,
  waitTimeoutSeconds: number
): string {
  const marker = quotePosixShellUnlessPlainNoAt(markerPath)
  const tmp = quotePosixShellUnlessPlainNoAt(`${markerPath}.tmp`)
  const nonceValue = quotePosixShellUnlessPlainNoAt(nonce)
  const timeout = Math.max(1, Math.floor(waitTimeoutSeconds))
  const startupSuccessCommand = buildPosixStartupSuccessCommand(startupCommand)
  // Keep the interactive wrapper one line to avoid visible quote-continuation prompts.
  return [
    `deadline=$((SECONDS + ${timeout}));`,
    `echo ${quotePosixShellUnlessPlainNoAt(SETUP_WAIT_MESSAGE)} >&2;`,
    'while :; do',
    `if [ -f ${marker} ]; then`,
    `IFS=: read -r seen status < ${marker} || true;`,
    `if [ "$seen" = ${nonceValue} ]; then`,
    `rm -f ${marker} ${tmp} 2>/dev/null;`,
    // Announce success so “Waiting for setup...” does not linger. Install launch functions only after setup
    // may have supplied codex; a fresh bash does not read Orca’s wrapper.
    `if [ "$status" = "0" ]; then ${posixProfileRecheck} echo ${quotePosixShellUnlessPlainNoAt(SETUP_COMPLETE_MESSAGE)} >&2;\n${getPosixCodexShellLaunchPreflight() + getPosixClaudeShellFunction()}if [ -n "\${${SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV}:-}" ]; then eval "\$${SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV}"; exit "$?"; else ${startupSuccessCommand}; fi; fi;`,
    `echo "${SETUP_FAILED_MESSAGE_PREFIX}\${status:-1}); skipping agent startup. See the Setup terminal for details." >&2;`,
    'exit "${status:-1}";',
    'fi;',
    'fi;',
    'if [ "$SECONDS" -ge "$deadline" ]; then',
    `echo ${quotePosixShellUnlessPlainNoAt(SETUP_WAIT_TIMEOUT_MESSAGE)} >&2;`,
    'exit 124;',
    'fi;',
    'sleep 1;',
    'done'
  ].join(' ')
}

function buildWindowsSetupCommand(
  runnerScriptPath: string,
  markerPath: string,
  nonce: string,
  completionToken?: string
): string {
  // Why: delayed expansion keeps path metacharacters as data when cmd invokes the batch runner.
  const script = [
    `$runner = ${quotePowerShellLiteral(runnerScriptPath)}`,
    `$marker = ${quotePowerShellLiteral(markerPath)}`,
    '$tmp = $marker + ".tmp"',
    `$nonce = ${quotePowerShellLiteral(nonce)}`,
    'Remove-Item -LiteralPath $marker, $tmp -Force -ErrorAction SilentlyContinue',
    '$processInfo = [System.Diagnostics.ProcessStartInfo]::new()',
    '$processInfo.FileName = $env:ComSpec',
    '$processInfo.Arguments = \'/d /s /v:on /c ""!ORCA_SETUP_RUNNER!""\'',
    '$processInfo.UseShellExecute = $false',
    '$processInfo.EnvironmentVariables["ORCA_SETUP_RUNNER"] = $runner',
    '$process = [System.Diagnostics.Process]::Start($processInfo)',
    '$process.WaitForExit()',
    '$setupStatus = $process.ExitCode',
    '$utf8 = [System.Text.UTF8Encoding]::new($false)',
    '[System.IO.File]::WriteAllText($tmp, ($nonce + ":" + $setupStatus + [Environment]::NewLine), $utf8)',
    'Move-Item -LiteralPath $tmp -Destination $marker -Force',
    ...(completionToken
      ? [
          `Write-Output (${quotePowerShellLiteral(setupCompletionMarkerPrefix(completionToken))} + $setupStatus)`
        ]
      : []),
    'exit $setupStatus'
  ].join('; ')

  return encodePowerShellInvocation(script)
}

function buildWindowsStartupCommand(
  markerPath: string,
  nonce: string,
  waitTimeoutSeconds: number
): string {
  const timeout = Math.max(1, Math.floor(waitTimeoutSeconds))
  // Use PowerShell for safe bounded marker polling; native Windows runners still launch through cmd.
  // Indentation is trimmed below: the encoded gate must fit the pane's 6000-char startup command budget.
  const script = [
    // User startup may invoke policy-gated .ps1; apply relief in-payload to avoid the flagged command-line switch.
    // Silence/restore module-autoload progress so stderr stays clean. Stop routes nonterminating autoload errors
    // to a reporting catch; never rethrow and abort startup over a broken security module.
    "$orcaProgress = $ProgressPreference; $ProgressPreference = 'SilentlyContinue'",
    'try { Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction Stop } ' +
      'catch { [Console]::Error.WriteLine("Orca: could not relax the execution policy for this " + ' +
      '"session (" + $_.FullyQualifiedErrorId + "). A startup command that runs a .ps1 " + ' +
      '"may be blocked.") }',
    '$ProgressPreference = $orcaProgress',
    `$marker = ${quotePowerShellLiteral(markerPath)}`,
    'if ([string]::IsNullOrWhiteSpace($marker)) {',
    '  [Console]::Error.WriteLine("Missing setup marker path.")',
    '  exit 1',
    '}',
    '$tmp = $marker + ".tmp"',
    `$nonce = ${quotePowerShellLiteral(nonce)}`,
    `$deadline = (Get-Date).AddSeconds(${timeout})`,
    `[Console]::Error.WriteLine(${quotePowerShellLiteral(SETUP_WAIT_MESSAGE)})`,
    'while ($true) {',
    '  if (Test-Path -LiteralPath $marker) {',
    '    $content = Get-Content -LiteralPath $marker -TotalCount 1',
    '    if ($content -match "^([0-9A-Za-z_-]+):([0-9]+)$" -and $Matches[1] -eq $nonce) {',
    '      $setupStatus = [int]$Matches[2]',
    '      Remove-Item -LiteralPath $marker, $tmp -Force -ErrorAction SilentlyContinue',
    '      if ($setupStatus -ne 0) {',
    `        [Console]::Error.WriteLine("${SETUP_FAILED_MESSAGE_PREFIX}$setupStatus); skipping agent startup. See the Setup terminal for details.")`,
    '        exit $setupStatus',
    '      }',
    `      $startup = $env:${SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV}`,
    '      if ([string]::IsNullOrWhiteSpace($startup)) {',
    '        [Console]::Error.WriteLine("Missing sequenced startup command.")',
    '        exit 1',
    '      }',
    // This powershell.exe lacks the pane bootstrap's agent wrappers, so 5.1 would split prompts at embedded quotes.
    // Define them after setup, which may install the agent. No FullLanguage guard: setup already needs it.
    `      $wrappers = $env:${SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV}`,
    `      if ($wrappers) { Invoke-Expression $wrappers; Remove-Item Env:${SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV} }`,
    `      [Console]::Error.WriteLine(${quotePowerShellLiteral(SETUP_COMPLETE_MESSAGE)})`,
    '      Invoke-Expression $startup',
    '      if ($global:LASTEXITCODE -ne $null) { exit $global:LASTEXITCODE }',
    '      if (-not $?) { exit 1 }',
    '      exit 0',
    '    }',
    '  }',
    '  if ((Get-Date) -ge $deadline) {',
    `    [Console]::Error.WriteLine(${quotePowerShellLiteral(SETUP_WAIT_TIMEOUT_MESSAGE)})`,
    '    exit 124',
    '  }',
    '  Start-Sleep -Seconds 1',
    '}'
  ]
    .map((line) => line.trimStart())
    .join('; ')

  return encodePowerShellInvocation(script)
}

// EncodedCommand is not policy-gated; omit the EDR-heavy ExecutionPolicy Bypass switch.
// Keep base64 because terminal panes reparse the command.
function encodePowerShellInvocation(script: string): string {
  return `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encodePowerShellCommand(script)}`
}
