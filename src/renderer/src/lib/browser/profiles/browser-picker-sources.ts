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
  const sources = browserPickerSources(
    await window.api.browser.sessionDetectBrowsers('firefox', cookiesOnly)
  )
  const firefox = sources.find((browser) => browser.family === 'firefox')
  return firefox
    ? previous.map((browser) => (browser.family === 'firefox' ? firefox : browser))
    : previous
}
