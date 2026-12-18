import { createRequire } from 'node:module'
import type * as WindowsNotifications from '@orca/windows-notifications'
import { loadWindowsNativeRegistry } from '../windows/windows-native-registry'

const requireFromMain = createRequire(__filename)

const PRIORITY_ONLY = 1
const ALARMS_ONLY = 2
const PRIORITY_ONLY_PROFILE_KEY =
  'Software\\Microsoft\\Windows\\CurrentVersion\\CloudStore\\Store\\DefaultAccount\\Current\\' +
  'default$windows.data.donotdisturb.quiethoursprofile$quiethoursprofilelist\\' +
  'windows.data.donotdisturb.quiethoursprofile$microsoft.quiethoursprofile.priorityonly'

/**
 * True when Focus Assist may silence toasts posted under `appUserModelId`. An unreadable Focus
 * Assist state fails open; Priority only keeps muting unless its priority list names the app.
 */
export function isAppSilencedByWindowsFocusAssist(appUserModelId: string): boolean {
  if (process.platform !== 'win32') {
    return false
  }
  let profile: ReturnType<typeof WindowsNotifications.getFocusAssistState>
  try {
    const native: typeof WindowsNotifications = requireFromMain('@orca/windows-notifications')
    profile = native.getFocusAssistState()
  } catch {
    return false
  }
  if (profile === PRIORITY_ONLY) {
    return !isOnPriorityList(appUserModelId)
  }
  return profile === ALARMS_ONLY
}

function isOnPriorityList(appUserModelId: string): boolean {
  try {
    const registry = loadWindowsNativeRegistry()
    const data = registry.getRegistryKey(registry.HK.CU, PRIORITY_ONLY_PROFILE_KEY)?.Data?.value
    if (!Array.isArray(data)) {
      return false
    }
    // Why: Data is an undocumented Bond CompactBinary blob whose allowedApps set stores each AUMID
    // as a varint UTF-16 length then UTF-16LE text, so this run matches only this exact id.
    return Buffer.from(data).includes(
      Buffer.concat([varint(appUserModelId.length), Buffer.from(appUserModelId, 'utf16le')])
    )
  } catch {
    return false
  }
}

function varint(value: number): Buffer {
  const bytes: number[] = []
  for (; value >= 0x80; value >>>= 7) {
    bytes.push((value & 0x7f) | 0x80)
  }
  bytes.push(value)
  return Buffer.from(bytes)
}
