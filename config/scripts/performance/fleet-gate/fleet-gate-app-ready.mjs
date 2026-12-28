// Waits for a launched copy's session-ready window; starts screencast and optional start clock at firstWindow.
import fs from 'node:fs'
import path from 'node:path'
import { attachScreencast, measureStartToUsable } from './fleet-gate-clocks.mjs'

const READY_TIMEOUT_MS = 300_000
const READY_POLL_MS = 50

export function buildLaunchArgs(buildDir, virtualDisplay) {
  const keychain = ['--password-store=basic', '--use-mock-keychain']
  if (process.platform !== 'linux') {
    return [...keychain, buildDir]
  }
  const display = virtualDisplay ? ['--ozone-platform=x11'] : ['--ozone-platform=headless']
  return [
    '--no-sandbox',
    '--disable-gpu',
    '--disable-gpu-compositing',
    '--disable-gpu-sandbox',
    '--disable-dev-shm-usage',
    '--in-process-gpu',
    ...display,
    ...keychain,
    buildDir
  ]
}

export async function readProvenMode(page) {
  return page.evaluate(async () => {
    const status = await window.api?.app?.desktopCoreOwner?.getStatus?.()
    return typeof status?.appliedOwner === 'string' ? status.appliedOwner : null
  })
}

function readWindowState() {
  return {
    url: location.href,
    hasApi: Boolean(window.api),
    hasStore: Boolean(window.__store),
    ready: window.__store?.getState().workspaceSessionReady ?? null,
    text: (document.body?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 300)
  }
}

/** The session-ready app window; on timeout, writes what every window showed so one run explains the failure. */
export async function waitForAppWindow(
  app,
  {
    label,
    userDataDir,
    outDir,
    stderrTail,
    spawnEpoch = null,
    enableScreencast = false,
    measureStart = false
  }
) {
  const consoleErrors = []
  const watch = (page) =>
    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push(message.text().slice(0, 300))
        consoleErrors.splice(0, Math.max(0, consoleErrors.length - 20))
      }
    })
  const firstPage = await app.firstWindow({ timeout: 180_000 })
  app.windows().forEach(watch)
  app.on('window', watch)
  let screencast = null
  let startTiming = null
  try {
    // Start the screencast at the first window on every OS before reading the start clock.
    if (enableScreencast || measureStart) {
      screencast = await attachScreencast(app, firstPage)
    }
    if (measureStart && typeof spawnEpoch === 'number') {
      startTiming = await measureStartToUsable(firstPage, screencast.cdp, spawnEpoch)
    }
    const deadline = Date.now() + READY_TIMEOUT_MS
    while (Date.now() < deadline) {
      for (const page of app.windows()) {
        const ready = await page
          .evaluate(() => window.__store?.getState().workspaceSessionReady === true)
          .catch(() => false)
        if (ready) {
          if ((enableScreencast || measureStart) && page !== firstPage) {
            await screencast?.stop()
            screencast = await attachScreencast(app, page)
          }
          return { page, startTiming, stopScreencast: screencast?.stop ?? null }
        }
      }
      await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS))
    }
    const windows = []
    for (const page of app.windows()) {
      windows.push(
        await page.evaluate(readWindowState).catch((error) => ({ error: String(error) }))
      )
    }
    fs.mkdirSync(outDir, { recursive: true })
    const stem = path.join(outDir, `not-ready-${label}-${Date.now()}`)
    await app
      .windows()[0]
      ?.screenshot({ path: `${stem}.png` })
      .catch(() => {})
    const userDataFiles = fs.readdirSync(userDataDir).slice(0, 40)
    fs.writeFileSync(
      `${stem}.json`,
      `${JSON.stringify({ windows, consoleErrors, stderrTail, userDataFiles }, null, 2)}\n`
    )
    console.log(
      `[fleet-gate] ${label} never became ready: ${JSON.stringify(windows).slice(0, 600)}`
    )
    console.log(
      `[fleet-gate] console errors: ${JSON.stringify(consoleErrors.slice(-5)).slice(0, 600)}`
    )
    console.log(`[fleet-gate] stderr tail: ${JSON.stringify(stderrTail.slice(-8)).slice(0, 800)}`)
    throw new Error(`${label} not session-ready after ${READY_TIMEOUT_MS / 1000}s (${stem}.json)`)
  } catch (error) {
    await screencast?.stop()
    throw error
  }
}
