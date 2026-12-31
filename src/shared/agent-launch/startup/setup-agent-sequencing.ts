import { quotePosixShellUnlessPlainNoAt } from '../../shell/launch/shell-argument-quoting'
import {
  decodePowerShellCommand,
  encodePowerShellCommand
} from '../../shell/launch/powershell-command-encoding'
import { getPosixCodexShellLaunchPreflight } from '../../shell/launch/agents/codex-shell-function'
import { getPosixClaudeShellFunction } from '../../shell/launch/agents/claude-shell-function'
import type { TuiAgent } from '../catalog/tui-agent'
import {
  getPowerShellAgentWrappers,
  POWERSHELL_AGENT_WRAPPER_NAMES
} from '../../shell/launch/agents/powershell-agent-wrappers'
import {
  nativeWindowsPathToPosixShellPath,
  resolveSetupRunnerCommand,
  type SetupRunnerCommandPlatform,
  type SetupRunnerShell
} from './setup-runner-command'
import { createNonSecureContextUuid } from '../../identifiers/non-secure-context-uuid'
import { quotePowerShellLiteral } from '../../shell/launch/powershell-native-argument'
import { setupCompletionMarkerPrefix } from './setup-completion-marker'
import { tokenizeStartupCommand } from './tui-agent-startup-shell'
import { escapeWindowsPowerShellPrompt } from './windows-powershell-prompt-quotes'

export const SETUP_AGENT_WAIT_TIMEOUT_SECONDS = 2 * 60 * 60
export const SETUP_WAIT_MESSAGE = 'Waiting for setup to finish before starting agent...'
export const SETUP_COMPLETE_MESSAGE = 'Setup finished; starting agent.'
export const SETUP_FAILED_MESSAGE_PREFIX = 'Setup failed (exit '
export const SETUP_WAIT_TIMEOUT_MESSAGE = 'Timed out waiting for setup before starting agent.'
export const SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV = 'ORCA_SEQUENCED_STARTUP_COMMAND'
export const SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV = 'ORCA_SEQUENCED_STARTUP_SCRIPT'
export const SETUP_AGENT_SEQUENCE_SETUP_SCRIPT_ENV = 'ORCA_SEQUENCED_SETUP_SCRIPT'

const POSIX_SETUP_AGENT_GATE_COMMAND = `bash -c 'eval "$${SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV}"'`
const WINDOWS_ENCODED_GATE_RE =
  /^powershell\.exe -NoProfile -NonInteractive -EncodedCommand ([A-Za-z0-9+/]+=*)$/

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
  /** Set when Orca built `startupCommand` to launch this agent. */
  launchAgent?: TuiAgent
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
        // The gate always runs Windows PowerShell 5.1, whatever shell the pane uses.
        [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: escapeWindowsPowerShellPrompt(
          args.startupCommand,
          args.launchAgent,
          POWERSHELL_AGENT_WRAPPER_NAMES
        ),
        // Why env: inlined, the wrappers push the encoded gate past the pane's command-line budget.
        [SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV]: getPowerShellAgentWrappers()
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
    startupCommand: POSIX_SETUP_AGENT_GATE_COMMAND,
    startupEnv: {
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
    // A closed Setup tab must end the agent's wait. Not INT: after Ctrl+C, Setup can run again there.
    'trap : HUP TERM',
    setupCommand,
    'status=$?',
    // A closing terminal signals more than once, and `mv` would die of it.
    "trap '' HUP TERM",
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
  const script = [
    `deadline=$((SECONDS + ${timeout}));`,
    `echo ${quotePosixShellUnlessPlainNoAt(SETUP_WAIT_MESSAGE)} >&2;`,
    'while :; do',
    `if [ -f ${marker} ]; then`,
    `IFS=: read -r seen status < ${marker} || true;`,
    `if [ "$seen" = ${nonceValue} ]; then`,
    `rm -f ${marker} ${tmp} 2>/dev/null;`,
    // Announce success so “Waiting for setup...” does not linger. Install launch functions only after setup
    // may have supplied codex; a fresh bash does not read Orca’s wrapper.
    `if [ "$status" = "0" ]; then echo ${quotePosixShellUnlessPlainNoAt(SETUP_COMPLETE_MESSAGE)} >&2;\n${getPosixCodexShellLaunchPreflight() + getPosixClaudeShellFunction()}if [ -n "\${${SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV}:-}" ]; then eval "\$${SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV}"; exit "$?"; else ${startupSuccessCommand}; fi; fi;`,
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

  return script
}

function buildPosixStartupSuccessCommand(startupCommand: string): string {
  if (
    hasUnquotedPosixCommandSeparator(startupCommand) ||
    hasLeadingPosixEnvAssignment(startupCommand)
  ) {
    return `eval ${quotePosixShellUnlessPlainNoAt(startupCommand)}; exit "$?"`
  }
  return `exec ${startupCommand}`
}

function hasLeadingPosixEnvAssignment(command: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(command.trimStart())
}

const hasUnquotedPosixCommandSeparator = (command: string): boolean =>
  posixCommandSteps(command).length > 1

/** What a shell runs one after the other, side by side or in a pipe: `a; b && c` is three steps. */
export function posixCommandSteps(command: string): string[] {
  const steps: string[] = []
  let quote: "'" | '"' | null = null
  let isAnsi = false
  let step = ''
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]
    if (char === '\\' && (quote !== "'" || isAnsi)) {
      step += command.slice(index, index + 2)
      index += 1
      continue
    }
    if (quote ? char === quote : char === "'" || char === '"') {
      quote = quote ? null : char === "'" ? "'" : '"'
      // In $'it\'s' a backslash escapes, unlike in other single quotes.
      isAnsi = quote === "'" && command[index - 1] === '$'
    } else if (!quote && /[;&|\n\r]/.test(char)) {
      steps.push(step)
      step = ''
      continue
    }
    step += char
  }
  steps.push(step)
  return steps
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

const WINDOWS_STARTUP_GATE_PREFIX = `${[
  // User startup may invoke policy-gated .ps1; apply relief in-payload to avoid the flagged command-line switch.
  // Silence/restore module-autoload progress so stderr stays clean. Stop routes nonterminating autoload errors
  // to a reporting catch; never rethrow and abort startup over a broken security module.
  "$orcaProgress = $ProgressPreference; $ProgressPreference = 'SilentlyContinue'",
  'try { Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction Stop } ' +
    'catch { [Console]::Error.WriteLine("Orca: could not relax the execution policy for this " + ' +
    '"session (" + $_.FullyQualifiedErrorId + "). A startup command that runs a .ps1 " + ' +
    '"may be blocked.") }',
  '$ProgressPreference = $orcaProgress'
].join('; ')}; $marker = `

const WINDOWS_STARTUP_GATE_MID_1 = `; ${[
  'if ([string]::IsNullOrWhiteSpace($marker)) {',
  '[Console]::Error.WriteLine("Missing setup marker path.")',
  'exit 1',
  '}',
  '$tmp = $marker + ".tmp"'
].join('; ')}; $nonce = `

const WINDOWS_STARTUP_GATE_MID_2 = '; $deadline = (Get-Date).AddSeconds('

const WINDOWS_STARTUP_GATE_SUFFIX = `); ${[
  `[Console]::Error.WriteLine(${quotePowerShellLiteral(SETUP_WAIT_MESSAGE)})`,
  'while ($true) {',
  'if (Test-Path -LiteralPath $marker) {',
  '$content = Get-Content -LiteralPath $marker -TotalCount 1',
  'if ($content -match "^([0-9A-Za-z_-]+):([0-9]+)$" -and $Matches[1] -eq $nonce) {',
  '$setupStatus = [int]$Matches[2]',
  'Remove-Item -LiteralPath $marker, $tmp -Force -ErrorAction SilentlyContinue',
  'if ($setupStatus -ne 0) {',
  `[Console]::Error.WriteLine("${SETUP_FAILED_MESSAGE_PREFIX}$setupStatus); skipping agent startup. See the Setup terminal for details.")`,
  'exit $setupStatus',
  '}',
  `$startup = $env:${SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV}`,
  'if ([string]::IsNullOrWhiteSpace($startup)) {',
  '[Console]::Error.WriteLine("Missing sequenced startup command.")',
  'exit 1',
  '}',
  `[Console]::Error.WriteLine(${quotePowerShellLiteral(SETUP_COMPLETE_MESSAGE)})`,
  // This powershell.exe lacks the pane bootstrap's agent wrappers, so 5.1 would split prompts at embedded quotes.
  // Define them after setup, which may install the agent. No FullLanguage guard: setup already needs it.
  `$wrappers = $env:${SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV}`,
  `if ($wrappers) { Invoke-Expression $wrappers; Remove-Item Env:${SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV} }`,
  'Invoke-Expression $startup',
  'if ($global:LASTEXITCODE -ne $null) { exit $global:LASTEXITCODE }',
  'if (-not $?) { exit 1 }',
  'exit 0',
  '}',
  '}',
  'if ((Get-Date) -ge $deadline) {',
  `[Console]::Error.WriteLine(${quotePowerShellLiteral(SETUP_WAIT_TIMEOUT_MESSAGE)})`,
  'exit 124',
  '}',
  'Start-Sleep -Seconds 1',
  '}'
].join('; ')}`

function isQuotedPowerShellGateLiteral(value: string): boolean {
  if (
    value.length < 2 ||
    !(
      (value.startsWith("'") && value.endsWith("'")) ||
      (value.startsWith('"') && value.endsWith('"'))
    )
  ) {
    return false
  }
  const parsed = tokenizeStartupCommand(value, 'powershell')
  return (
    parsed.ok &&
    parsed.tokens.length === 1 &&
    parsed.spans[0].start === 0 &&
    parsed.spans[0].end === value.length &&
    !parsed.spans[0].divergesFromShell &&
    !parsed.spans[0].shellExpands
  )
}

function isGeneratedWindowsSetupGateScript(script: string): boolean {
  if (
    !script.startsWith(WINDOWS_STARTUP_GATE_PREFIX) ||
    !script.endsWith(WINDOWS_STARTUP_GATE_SUFFIX)
  ) {
    return false
  }
  const body = script.slice(
    WINDOWS_STARTUP_GATE_PREFIX.length,
    script.length - WINDOWS_STARTUP_GATE_SUFFIX.length
  )
  const mid1Index = body.indexOf(WINDOWS_STARTUP_GATE_MID_1)
  if (mid1Index <= 0) {
    return false
  }
  const markerLiteral = body.slice(0, mid1Index)
  const afterMid1 = body.slice(mid1Index + WINDOWS_STARTUP_GATE_MID_1.length)
  const mid2Index = afterMid1.indexOf(WINDOWS_STARTUP_GATE_MID_2)
  if (mid2Index <= 0) {
    return false
  }
  const nonceLiteral = afterMid1.slice(0, mid2Index)
  const timeoutText = afterMid1.slice(mid2Index + WINDOWS_STARTUP_GATE_MID_2.length)
  return (
    /^\d+$/.test(timeoutText) &&
    isQuotedPowerShellGateLiteral(markerLiteral) &&
    isQuotedPowerShellGateLiteral(nonceLiteral)
  )
}

/**
 * Returns the shell dialect (`'posix'` or `'powershell'`) that executes `ORCA_SEQUENCED_STARTUP_COMMAND`
 * only when `command` strictly matches one of the outer setup gates generated by
 * `createSequencedSetupAgentCommands`. Returns `null` for every other command.
 */
export function detectSequencedSetupAgentGateShell(command: string): 'posix' | 'powershell' | null {
  const trimmed = command.trim()
  if (trimmed === POSIX_SETUP_AGENT_GATE_COMMAND) {
    return 'posix'
  }
  const encodedMatch = WINDOWS_ENCODED_GATE_RE.exec(trimmed)
  if (!encodedMatch) {
    return null
  }
  const decoded = decodePowerShellCommand(encodedMatch[1])
  return decoded !== null && isGeneratedWindowsSetupGateScript(decoded) ? 'powershell' : null
}

function buildWindowsStartupCommand(
  markerPath: string,
  nonce: string,
  waitTimeoutSeconds: number
): string {
  const timeout = Math.max(1, Math.floor(waitTimeoutSeconds))
  // Use PowerShell for safe bounded marker polling; native Windows runners still launch through cmd.
  // Indentation is trimmed below: the encoded gate must fit the pane's 6000-char startup command budget.
  const script =
    WINDOWS_STARTUP_GATE_PREFIX +
    quotePowerShellLiteral(markerPath) +
    WINDOWS_STARTUP_GATE_MID_1 +
    quotePowerShellLiteral(nonce) +
    WINDOWS_STARTUP_GATE_MID_2 +
    String(timeout) +
    WINDOWS_STARTUP_GATE_SUFFIX

  return encodePowerShellInvocation(script)
}

// EncodedCommand is not policy-gated; omit the EDR-heavy ExecutionPolicy Bypass switch.
// Keep base64 because terminal panes reparse the command.
function encodePowerShellInvocation(script: string): string {
  return `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encodePowerShellCommand(script)}`
}
