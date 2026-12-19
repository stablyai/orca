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
const SYSTEM32_POWERSHELL_EXE =
  /^[A-Za-z]:\/(?:[^/\r\n]+\/)*System32\/WindowsPowerShell\/v1\.0\/powershell\.exe$/i
const POWERSHELL_PREAMBLE =
  WINDOWS_POWERSHELL_HOOK_PROGRESS_PREFIX + WINDOWS_POWERSHELL_HOOK_POLICY_BYPASS

function isNativeHookExe(exePath: string): boolean {
  return NATIVE_EXE_SUFFIX.test(exePath.replaceAll('\\', '/'))
}

function parseEncodedPowerShellCommand(
  command: string
): { launcher: string; payload: string } | null {
  const trimmed = command.trim()
  let launcher = ''
  let index = 0
  while (index < trimmed.length) {
    const char = trimmed[index]!
    if (/\s/.test(char)) {
      break
    }
    if (trimmed.startsWith("'`'", index)) {
      launcher += '`'
      index += 3
      continue
    }
    if (char === '"') {
      const end = trimmed.indexOf('"', index + 1)
      if (end === -1) {
        return null
      }
      const segment = trimmed.slice(index + 1, end)
      if (!segment || /[\r\n]/.test(segment)) {
        return null
      }
      launcher += segment
      index = end + 1
      continue
    }
    if (/[;&|<>\r\n]/.test(char)) {
      return null
    }
    launcher += char
    index += 1
  }
  const match = trimmed
    .slice(index)
    .trim()
    .match(/^-NoProfile\s+-EncodedCommand\s+([A-Za-z0-9+/=]+)$/)
  return launcher && match ? { launcher: launcher.replaceAll('\\', '/'), payload: match[1]! } : null
}

/** Recognizes only the exact command-only native hook guards Orca generates. */
export function isOwnedWindowsNativeHookGuardCommand(command: string, agentName: string): boolean {
  const direct = parseWindowsNativeHookGuardCommand(command)
  if (direct) {
    return direct.agent === agentName && isNativeHookExe(direct.exePath)
  }
  const encoded = parseEncodedPowerShellCommand(command)
  if (!encoded || !SYSTEM32_POWERSHELL_EXE.test(encoded.launcher)) {
    return false
  }
  let decoded: string
  try {
    decoded = Buffer.from(encoded.payload, 'base64').toString('utf16le').trim()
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
