import { systemPreferences } from 'electron'
import type { HourCycle } from '#shared/i18n/system-hour-cycle'
import { loadWindowsNativeRegistry } from '../../windows/windows-native-registry'

/** Windows time pattern such as `HH:mm` or `h:mm tt`; quoted text is literal (`HH 'h' mm`). */
export function hourCycleFromWindowsTimePattern(pattern: string): HourCycle | undefined {
  const fields = pattern.replace(/'[^']*'/g, '')
  if (fields.includes('H')) {
    return 'h23'
  }
  return fields.includes('h') ? 'h12' : undefined
}

function readWindowsHourCycle(): HourCycle | undefined {
  try {
    const registry = loadWindowsNativeRegistry()
    const pattern = registry.getRegistryKey(registry.HK.CU, 'Control Panel\\International')
      ?.sShortTime?.value
    return typeof pattern === 'string' ? hourCycleFromWindowsTimePattern(pattern) : undefined
  } catch {
    return undefined
  }
}

/** The clock the user's desktop shows, or undefined when only the UI language can decide. */
export function readSystemHourCycle(): HourCycle | undefined {
  if (process.platform === 'win32') {
    return readWindowsHourCycle()
  }
  if (process.platform !== 'darwin') {
    return undefined
  }
  // macOS writes one of these only when the 24-hour switch differs from the region's own clock.
  if (systemPreferences.getUserDefault('AppleICUForce24HourTime', 'boolean')) {
    return 'h23'
  }
  return systemPreferences.getUserDefault('AppleICUForce12HourTime', 'boolean') ? 'h12' : undefined
}
