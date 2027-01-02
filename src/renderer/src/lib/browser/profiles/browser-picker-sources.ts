import type { BrowserSlice } from '@/store/slices/browser/browser-slice-contract'
import { browserPickerSources } from '#shared/browser/import/firefox-profile-labels'

type PickerSources = BrowserSlice['detectedBrowsers']

export async function desktopBrowserPickerSources(
  previous: PickerSources | null,
  cookiesOnly = false
): Promise<PickerSources> {
  if (!previous) {
    return browserPickerSources(
      await window.api.browser.sessionDetectBrowsers(undefined, cookiesOnly)
    )
  }
  // Reopening a picker should pick up Firefox renames without re-scanning other browsers.
  if (!previous.some((browser) => browser.family === 'firefox')) {
    return previous
  }
  // A history-only result lets us distinguish removed cookies from a failed refresh.
  const sources = await window.api.browser.sessionDetectBrowsers('firefox')
  const result = sources.find((browser) => browser.family === 'firefox')
  if (!result) {
    return previous
  }
  if (cookiesOnly && result.profiles.every((profile) => profile.available?.cookies === false)) {
    return previous.filter((browser) => browser.family !== 'firefox')
  }
  const [firefox] = browserPickerSources([result])
  return previous.map((browser) => (browser.family === 'firefox' ? firefox : browser))
}
