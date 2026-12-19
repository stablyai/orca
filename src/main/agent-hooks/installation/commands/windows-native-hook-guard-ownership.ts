import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from './windows-native-hook-executable'
import {
  parseWindowsNativeHookGuardCommand,
  parseWindowsNativeHookGuardPowerShellScript
} from './windows-native-hook-guard-command'
import {
  WINDOWS_POWERSHELL_HOOK_POLICY_BYPASS,
  WINDOWS_POWERSHELL_HOOK_PROGRESS_PREFIX
} from './windows-powershell-hook-launcher'

const NATIVE_EXE_SUFFIX = new RegExp(
  `(?:^|/)agent-hooks/${WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME.replaceAll('.', '\\.')}$`,
  'i'
)
const ENCODED_POWERSHELL_NATIVE_GUARD =
  /^("[^"\r\n]*"|[^\s;&|<>\r\n]+)\s+-NoProfile\s+-EncodedCommand\s+([A-Za-z0-9+/=]+)$/
const SYSTEM32_POWERSHELL_EXE =
  /^[A-Za-z]:\/(?:[A-Za-z0-9_.~ -]+\/)*System32\/WindowsPowerShell\/v1\.0\/powershell\.exe$/i
const POWERSHELL_PREAMBLE =
  WINDOWS_POWERSHELL_HOOK_PROGRESS_PREFIX + WINDOWS_POWERSHELL_HOOK_POLICY_BYPASS

function isNativeHookExe(exePath: string): boolean {
  return NATIVE_EXE_SUFFIX.test(exePath.replaceAll('\\', '/'))
}

/** Recognizes only the exact command-only native hook guards Orca generates. */
export function isOwnedWindowsNativeHookGuardCommand(command: string, agentName: string): boolean {
  const direct = parseWindowsNativeHookGuardCommand(command)
  if (direct) {
    return direct.agent === agentName && isNativeHookExe(direct.exePath)
  }
  const match = command.trim().match(ENCODED_POWERSHELL_NATIVE_GUARD)
  if (!match) {
    return false
  }
  const launcher = match[1]!.replace(/^"|"$/g, '').replaceAll('\\', '/')
  if (!SYSTEM32_POWERSHELL_EXE.test(launcher)) {
    return false
  }
  let decoded: string
  try {
    decoded = Buffer.from(match[2]!, 'base64').toString('utf16le').trim()
  } catch {
    return false
  }
  if (!decoded.startsWith(POWERSHELL_PREAMBLE)) {
    return false
  }
  const guard = parseWindowsNativeHookGuardPowerShellScript(
    decoded.slice(POWERSHELL_PREAMBLE.length)
  )
  return guard !== null && guard.agent === agentName && isNativeHookExe(guard.exePath)
}
