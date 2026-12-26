import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { isWindowsRemoteHost } from '../../ssh/remote-host/ssh-remote-platform'

import { powerShellCommand } from '../../ssh/remote-exec/ssh-remote-powershell'
import { quotePowerShellLiteral as powerShellLiteral } from '../../../shared/shell/launch/powershell-native-argument'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'

export const REMOTE_STAGE_PREFIX = '.stage-'

export function completeProbeSucceeded(output: string, onStages?: () => void): boolean {
  if (onStages && output.trim() === 'OK_STAGED') {
    onStages()
    return true
  }
  return output.trim() === 'OK'
}

// UTF-16LE + Base64 expands each script character by ~2.67x; keep each Windows batch well under sshd's 8,000-char line cap.
const WINDOWS_PROBE_SCRIPT_MAX_CHARS = 2_400

function windowsProbeScript(remoteInstallDir: string, filenames: readonly string[]): string {
  const required = filenames.map((filename) => powerShellLiteral(filename)).join(',')
  return [
    `$d = ${powerShellLiteral(remoteInstallDir)}`,
    '$ok = Test-Path -LiteralPath $d -PathType Container',
    `if ($ok) { foreach ($f in @(${required})) { if (-not (Test-Path -LiteralPath ([System.IO.Path]::Combine($d, $f)) -PathType Leaf)) { $ok = $false; break } } }`,
    "if ($ok) { 'OK' } else { 'MISSING' }"
  ].join('; ')
}

/**
 * Require the directory and every declared regular-file artifact; incomplete installs must report
 * missing. With `gcClaimPath`, a held cleanup claim reports CLAIMED (never complete) in the same exec.
 */
export function probeRemoteInstallCompleteCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  requiredFilenames: readonly string[],
  checkStages = false,
  gcClaimPath?: string
): string {
  const probe = slotProbeCommand(host, remoteInstallDir, requiredFilenames, checkStages)
  if (gcClaimPath === undefined) {
    return probe
  }
  return isWindowsRemoteHost(host)
    ? powerShellCommand(
        claimedOr(gcClaimPath, windowsProbeScript(remoteInstallDir, requiredFilenames))
      )
    : `if test -e ${quotePosixShell(gcClaimPath)}; then echo CLAIMED; else ${probe}; fi`
}

function claimedOr(gcClaimPath: string, script: string): string {
  return `if (Test-Path -LiteralPath ${powerShellLiteral(gcClaimPath)}) { 'CLAIMED' } else { ${script} }`
}

function slotProbeCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  requiredFilenames: readonly string[],
  checkStages: boolean
): string {
  if (!isWindowsRemoteHost(host)) {
    // Use relative artifacts inside a subshell to fit gateway exec budgets without leaking cd (#30491).
    const fileTests = requiredFilenames
      .map((filename) => `&& test -f ${quotePosixShell(filename)} `)
      .join('')
    if (checkStages) {
      return `(cd ${quotePosixShell(remoteInstallDir)} 2>/dev/null ${fileTests} || { echo MISSING; exit 0; }; for stale in ${REMOTE_STAGE_PREFIX}*; do if [ -e "$stale" ] || [ -L "$stale" ]; then echo OK_STAGED; exit 0; fi; done; echo OK)`
    }
    return `(cd ${quotePosixShell(remoteInstallDir)} 2>/dev/null ${fileTests}) && echo OK || echo MISSING`
  }
  return powerShellCommand(windowsProbeScript(remoteInstallDir, requiredFilenames))
}

/** Split large Windows artifact lists across inline probes so each stays within sshd/cmd.exe's 8,000-char line limit. */
export function probeRemoteInstallCompleteCommands(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  requiredFilenames: readonly string[],
  checkStages = false,
  gcClaimPath?: string
): string[] {
  if (!isWindowsRemoteHost(host) || requiredFilenames.length === 0) {
    return [
      probeRemoteInstallCompleteCommand(
        host,
        remoteInstallDir,
        requiredFilenames,
        checkStages,
        gcClaimPath
      )
    ]
  }
  // Every batch carries the claim check so none can report OK alone; it adds no exec.
  const script = (filenames: readonly string[]): string => {
    const probe = windowsProbeScript(remoteInstallDir, filenames)
    return gcClaimPath === undefined ? probe : claimedOr(gcClaimPath, probe)
  }
  const commands: string[] = []
  let batch: string[] = []
  for (const filename of requiredFilenames) {
    const candidate = [...batch, filename]
    if (batch.length > 0 && script(candidate).length > WINDOWS_PROBE_SCRIPT_MAX_CHARS) {
      commands.push(powerShellCommand(script(batch)))
      batch = [filename]
    } else {
      batch = candidate
    }
  }
  if (batch.length > 0) {
    commands.push(powerShellCommand(script(batch)))
  }
  return commands
}
