import { win32 } from 'node:path'
import {
  MANAGED_HOOK_TIMEOUT_SECONDS,
  type HookCommandConfig
} from '../../agent-hooks/installation/configuration/hook-config-schema'
import { wrapWindowsDirectCmdHookCommand } from '../../agent-hooks/installation/commands/windows-direct-cmd-hook-command'
import { wrapWindowsPowerShellEncodedCommand } from '../../agent-hooks/installation/commands/windows-powershell-hook-launcher'
import { isSafeUnicodeWindowsBatchHookPath } from '../../agent-hooks/installation/commands/windows-hook-command'
import { quotePowerShellLiteral } from '../../../shared/shell/launch/powershell-native-argument'

// Some compatible consumers ignore args, so keep the invocation self-contained.
export function getWindowsManagedLifecycleHook(scriptPath: string): HookCommandConfig {
  const directCommand = wrapWindowsDirectCmdHookCommand(scriptPath)
  if (directCommand) {
    return { type: 'command', command: directCommand, timeout: MANAGED_HOOK_TIMEOUT_SECONDS }
  }
  return {
    type: 'command',
    command: wrapWindowsPowerShellEncodedCommand(getWindowsPowerShellLifecycleCommand(scriptPath), {
      useProcessPolicyEnvironment: isSafeUnicodeWindowsBatchHookPath(scriptPath)
    }),
    timeout: MANAGED_HOOK_TIMEOUT_SECONDS
  }
}

export function getWindowsPowerShellLifecycleCommand(scriptPath: string): string {
  const scriptFileName = win32.basename(scriptPath)
  const quotedRelativePath = quotePowerShellLiteral(`.orca\\agent-hooks\\${scriptFileName}`)
  return (
    `$scriptPath = Join-Path $env:USERPROFILE ${quotedRelativePath}; ` +
    'if (Test-Path -LiteralPath $scriptPath -PathType Leaf) { & $scriptPath; exit $LASTEXITCODE }; ' +
    "[Console]::In.ReadToEnd() | Out-Null; Write-Output '{}'; exit 0"
  )
}
