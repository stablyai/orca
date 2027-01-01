import { systemPreferences } from 'electron'
import type { HourCycle } from '#shared/i18n/system-hour-cycle'
import { loadWindowsNativeRegistry } from '../../windows/windows-native-registry'

/** Windows time pattern such as `HH:mm` or `h:mm tt`; quoted text is literal (`HH 'h' mm`). */
function hourCycleFromWindowsTimePattern(pattern: string): HourCycle | undefined {
  const fields = pattern.replace(/'[^']*'/g, '')
  if (fields.includes('H')) {
    return 'h23'
  }
  return fields.includes('h') ? 'h12' : undefined
}

function regionHourCycle(localeName: string): HourCycle | undefined {
  const [region] = Intl.DateTimeFormat.supportedLocalesOf(localeName)
  if (!region) {
    return undefined
  }
  const { hourCycle } = new Intl.DateTimeFormat(region, { hour: 'numeric' }).resolvedOptions()
  return hourCycle === 'h23' || hourCycle === 'h24' ? 'h23' : 'h12'
}

function readWindowsHourCycle(): HourCycle | undefined {
  try {
    const registry = loadWindowsNativeRegistry()
    const values = registry.getRegistryKey(registry.HK.CU, 'Control Panel\\International')
    const pattern = values?.sShortTime?.value
    const localeName = values?.LocaleName?.value
    if (typeof pattern !== 'string' || typeof localeName !== 'string') {
      return undefined
    }
    // Windows always stores a pattern, so only one that differs from the region's own is a choice.
    const chosen = hourCycleFromWindowsTimePattern(pattern)
    const usual = regionHourCycle(localeName)
    return usual && chosen !== usual ? chosen : undefined
  } catch {
    return undefined
  }
}

/** The clock the user picked against their region's own, or undefined to let the UI language decide. */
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
