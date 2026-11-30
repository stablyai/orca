import { encodePowerShellCommand } from '../../../shared/shell/launch/powershell-command-encoding'
import { CMD_EXE_COMMAND_LINE_MAX_CHARS } from '../../providers/shell-launch/windows/shell-args'

// Stock sshd reparses exec through cmd.exe; budget below its 8,191-character ceiling for the added /c wrapper.
const WINDOWS_REMOTE_COMMAND_LINE_BUDGET_CHARS = 8_000

/** Choose PowerShell 7 only after probing; stock Windows supplies 5.1, which mishandles redirected binary stdin. */
type WindowsPowerShellExecutable = 'powershell.exe' | 'pwsh.exe'

let selfExtractingPowerShellScript: ((script: string) => string) | undefined
let selfExtractingPowerShellScriptLoadFailure: unknown

// Antivirus heuristics delete the chunk holding the decompress-and-run bootstrap; a static import would take startup down with it (#52293).
// Load eagerly, not on first use: it settles within microtasks, before any SSH command can be built.
void import('./ssh-remote-powershell-self-extracting-script').then(
  (loaded) => {
    selfExtractingPowerShellScript = loaded.selfExtractingPowerShellScript
  },
  (error: unknown) => {
    selfExtractingPowerShellScriptLoadFailure = error
    console.warn(
      '[ssh] PowerShell compression fallback failed to load; antivirus may have removed it from the Orca install:',
      error
    )
  }
)

// Encoding protects DefaultShell reparsing; ExecutionPolicy Bypass is ineffective for inline code and adds EDR risk.
// INVARIANT: remote payloads must not load script files (.ps1/.psm1, dot-source or -File); execution policy gates those.
// If file loading becomes necessary, set process policy in-payload as buildWindowsStartupCommand does; never restore the CLI bypass switch.
export function powerShellCommand(
  script: string,
  executable: WindowsPowerShellExecutable = 'powershell.exe'
): string {
  const inline = encodedPowerShellCommand(script, executable)
  if (inline.length <= WINDOWS_REMOTE_COMMAND_LINE_BUDGET_CHARS) {
    return inline
  }
  if (!selfExtractingPowerShellScript) {
    throw new Error(
      `Remote Windows command needs ${inline.length} characters, over the ${WINDOWS_REMOTE_COMMAND_LINE_BUDGET_CHARS} Orca budgets for a line sshd hands to cmd.exe, and the compression fallback did not load. Antivirus software may have removed it from the Orca install.`,
      { cause: selfExtractingPowerShellScriptLoadFailure }
    )
  }
  // Gzip offsets UTF-16LE/base64 expansion enough to fit repetitive scripts under cmd's limit.
  const compressed = encodedPowerShellCommand(selfExtractingPowerShellScript(script), executable)
  if (compressed.length > WINDOWS_REMOTE_COMMAND_LINE_BUDGET_CHARS) {
    throw new Error(
      `Remote Windows command needs ${compressed.length} characters; Orca budgets ${WINDOWS_REMOTE_COMMAND_LINE_BUDGET_CHARS} for a line sshd hands to cmd.exe, which itself refuses more than ${CMD_EXE_COMMAND_LINE_MAX_CHARS}.`
    )
  }
  return compressed
}

// Orca decodes stdout as UTF-8; unpinned, PowerShell 5.1 and 7 write the OEM code page over sshd, garbling non-ASCII paths (#52750). Without a console the assignment throws.
const UTF8_OUTPUT_PREAMBLE =
  'try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}; '

function encodedPowerShellCommand(script: string, executable: WindowsPowerShellExecutable): string {
  const command = `${UTF8_OUTPUT_PREAMBLE}${script}`
  return `${executable} -NoProfile -NonInteractive -EncodedCommand ${encodePowerShellCommand(command)}`
}
