import { useSyncExternalStore } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { isWindowsDesktopClient } from '@/lib/files/os-open/windows-path-access'
import { createListenerSet } from '../../../../../../shared/collections/listener-set'

// One font list backs every font picker, so its availability is shared too.
let installedFontsUnavailable = false
const listeners = createListenerSet()

export function setInstalledFontsUnavailable(unavailable: boolean): void {
  // Browsers never expose installed fonts to the web client, so there is no failure to report.
  const next = unavailable && !isWebClientLocation()
  if (installedFontsUnavailable === next) {
    return
  }
  installedFontsUnavailable = next
  listeners.notify()
}

function getInstalledFontsUnavailable(): boolean {
  return installedFontsUnavailable
}

export function useInstalledFontsUnavailable(): boolean {
  return useSyncExternalStore(listeners.subscribe, getInstalledFontsUnavailable)
}

// Chromium enumerates Windows fonts in-process; main's PowerShell fallback can be blocked by policy.
export async function listInstalledFontFamilies(): Promise<string[]> {
  if (isWindowsDesktopClient() && window.queryLocalFonts) {
    try {
      const fonts = await window.queryLocalFonts()
      const families = [...new Set(fonts.map((font) => font.family.trim()).filter(Boolean))]
      if (families.length > 0) {
        return families.sort((a, b) => a.localeCompare(b))
      }
    } catch (error) {
      console.warn('[fonts] queryLocalFonts failed; falling back to the OS font list:', error)
    }
  }
  return window.api.settings.listFonts()
}
