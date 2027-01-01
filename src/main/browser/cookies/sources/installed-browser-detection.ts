import { isMainThread } from 'node:worker_threads'
import {
  type BrowserDetectionOptions,
  type BrowserPickerOptions,
  detectChromiumBrowser,
  detectFirefox,
  detectSafari,
  selectFirefox
} from './browser-cookie-detection'
import { CHROMIUM_BROWSERS, type DetectedBrowser } from './browser-cookie-source-profiles'

// Apart from browser-cookie-detection so workers that only scan never bundle the cookie worker client.
export async function detectAvailableFirefox(
  options?: BrowserPickerOptions,
  directory?: string
): Promise<DetectedBrowser | null> {
  if (!isMainThread) {
    return detectFirefox(options, directory)
  }
  try {
    const { detectFirefoxInWorker } =
      await import('./source-sites/browser-cookie-source-sites-client')
    return selectFirefox(await detectFirefoxInWorker(directory), options)
  } catch (error) {
    console.warn('[browser] Firefox discovery failed', error)
    return null
  }
}

export async function detectInstalledBrowserByFamily(
  family: string,
  options?: BrowserDetectionOptions
): Promise<DetectedBrowser | null> {
  if (family === 'firefox') {
    return detectAvailableFirefox(
      options,
      options?.allowProfileFallback === false ? options.profileDirectory : undefined
    )
  }
  if (family === 'safari') {
    return detectSafari(options)
  }
  const chromium = CHROMIUM_BROWSERS.find((browser) => browser.family === family)
  return chromium ? detectChromiumBrowser(chromium, options) : null
}

export async function detectInstalledBrowsers(
  options?: BrowserPickerOptions
): Promise<DetectedBrowser[]> {
  const detected: DetectedBrowser[] = []
  for (const browser of CHROMIUM_BROWSERS) {
    const found = await detectChromiumBrowser(browser, options)
    if (found) {
      detected.push(found)
    }
  }

  const firefox = await detectAvailableFirefox(options)
  if (firefox) {
    detected.push(firefox)
  }

  const safari = await detectSafari(options)
  if (safari) {
    detected.push(safari)
  }

  // Pickers preselect the first browser, so ones macOS blocks go last.
  return detected.sort((a, b) => Number(a.privacyDenied ?? 0) - Number(b.privacyDenied ?? 0))
}
