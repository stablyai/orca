import {
  encodePowerShellCommand,
  POWERSHELL_UTF8_OUTPUT_PREAMBLE
} from '../../../shared/shell/launch/powershell-command-encoding'
import { quotePowerShellLiteral } from '../../../shared/shell/launch/powershell-native-argument'
import { CMD_EXE_COMMAND_LINE_MAX_CHARS } from '../../providers/shell-launch/windows/shell-args'

// Stock sshd reparses exec through cmd.exe; budget below its 8,191-character ceiling for the added /c wrapper.
const WINDOWS_REMOTE_COMMAND_LINE_BUDGET_CHARS = 8_000

/** Choose PowerShell 7 only after probing; stock Windows supplies 5.1, which mishandles redirected binary stdin. */
type WindowsPowerShellExecutable = 'powershell.exe' | 'pwsh.exe'

// Encoding protects DefaultShell reparsing; ExecutionPolicy Bypass is ineffective for inline code and adds EDR risk.
// INVARIANT: remote payloads must not load script files (.ps1/.psm1, dot-source or -File); execution policy gates those.
// If file loading becomes necessary, set process policy in-payload as buildWindowsStartupCommand does; never restore the CLI bypass switch.
export function powerShellCommand(
  script: string,
  executable: WindowsPowerShellExecutable = 'powershell.exe'
): string {
  const inline = encodedPowerShellCommand(script, executable)
  if (inline.length > WINDOWS_REMOTE_COMMAND_LINE_BUDGET_CHARS) {
    // Deliver longer scripts with runWindowsScriptFile; a decompress-and-run bootstrap gets the Orca install quarantined (#23999).
    throw new Error(
      `Remote Windows command needs ${inline.length} characters; Quibo budgets ${WINDOWS_REMOTE_COMMAND_LINE_BUDGET_CHARS} for a line sshd hands to cmd.exe, which itself refuses more than ${CMD_EXE_COMMAND_LINE_MAX_CHARS}.`
    )
  }
  return inline
}

/** Runs a script Orca uploaded as plain text. Reading the text is not a script-file load, so execution policy does not gate it. */
export function powerShellScriptFileCommand(scriptPath: string): string {
  return powerShellCommand(
    [
      `$orcaScriptFile = ${quotePowerShellLiteral(scriptPath)}`,
      'try { $orcaScriptText = [System.IO.File]::ReadAllText($orcaScriptFile) } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }',
      'Remove-Item -LiteralPath $orcaScriptFile -Force -ErrorAction SilentlyContinue',
      // Dot-source so the script keeps top-level scope and `exit` semantics.
      '. ([scriptblock]::Create($orcaScriptText))'
    ].join('; ')
  )
}

function encodedPowerShellCommand(script: string, executable: WindowsPowerShellExecutable): string {
  // PowerShell 7 also writes the OEM code page over sshd, garbling non-ASCII paths (#52750).
  const command = `${POWERSHELL_UTF8_OUTPUT_PREAMBLE}${script}`
  return `${executable} -NoProfile -NonInteractive -EncodedCommand ${encodePowerShellCommand(command)}`
}
