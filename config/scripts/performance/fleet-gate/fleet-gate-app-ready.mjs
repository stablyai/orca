// Waits for a launched copy's session-ready window; on timeout, saves what every window showed.
import fs from 'node:fs'
import path from 'node:path'

const READY_TIMEOUT_MS = 300_000
const READY_POLL_MS = 50

function readWindowState() {
  return {
    url: location.href,
    hasApi: Boolean(window.api),
    hasStore: Boolean(window.__store),
    ready: window.__store?.getState().workspaceSessionReady ?? null,
    text: (document.body?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 300)
  }
}

function waitForPageReady(page, deadline, isDone) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (ready) => {
      if (!settled) {
        settled = true
        resolve(ready)
      }
    }
    const attempt = async () => {
      while (!settled && !isDone()) {
        const remaining = deadline - Date.now()
        if (remaining <= 0 || page.isClosed()) {
          finish(false)
          return
        }
        const ok = await page
          .evaluate(
            ({ timeoutMs, pollMs }) =>
              new Promise((resolveEval) => {
                const evalDeadline = Date.now() + timeoutMs
                let unsubscribe = null
                let done = false
                const finishEval = (value) => {
                  if (done) {
                    return
                  }
                  done = true
                  clearInterval(timer)
                  try {
                    unsubscribe?.()
                  } catch {
                    // Ignore teardown errors during page reload.
                  }
                  resolveEval(value)
                }
                const checkStore = () => {
                  const store = window.__store
                  if (!store) {
                    return false
                  }
                  if (store.getState().workspaceSessionReady === true) {
                    finishEval(true)
                    return true
                  }
                  if (!unsubscribe && typeof store.subscribe === 'function') {
                    unsubscribe = store.subscribe((state) => {
                      if (state?.workspaceSessionReady === true) {
                        finishEval(true)
                      }
                    })
                  }
                  return false
                }
                const timer = setInterval(() => {
                  if (checkStore()) {
                    return
                  }
                  if (Date.now() >= evalDeadline) {
                    finishEval(false)
                  }
                }, pollMs)
                checkStore()
              }),
            { timeoutMs: remaining, pollMs: READY_POLL_MS }
          )
          .catch(() => null)
        if (ok === true) {
          finish(true)
          return
        }
        if (ok === false) {
          finish(false)
          return
        }
        await new Promise((r) => setTimeout(r, READY_POLL_MS))
      }
      finish(false)
    }
    void attempt()
  })
}

/** The session-ready app window; on timeout, writes what every window showed so one run explains the failure. */
export async function waitForAppWindow(app, { label, userDataDir, outDir, stderrTail }) {
  const consoleErrors = []
  const deadline = Date.now() + READY_TIMEOUT_MS
  let done = false
  let resolveReady
  const readyPromise = new Promise((resolve) => {
    resolveReady = resolve
  })
  const watched = new Set()
  const watch = (page) => {
    if (done || watched.has(page)) {
      return
    }
    watched.add(page)
    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push(message.text().slice(0, 300))
        consoleErrors.splice(0, Math.max(0, consoleErrors.length - 20))
      }
    })
    void waitForPageReady(page, deadline, () => done).then((ready) => {
      if (ready && !done) {
        resolveReady(page)
      }
    })
  }
  await app.firstWindow({ timeout: 180_000 })
  app.windows().forEach(watch)
  app.on('window', watch)
  const remaining = Math.max(0, deadline - Date.now())
  let timeoutTimer = null
  const page = await Promise.race([
    readyPromise,
    new Promise((resolve) => {
      timeoutTimer = setTimeout(() => resolve(null), remaining)
    })
  ])
  done = true
  clearTimeout(timeoutTimer)
  app.off?.('window', watch)
  if (page) {
    return page
  }
  const windows = []
  for (const page of app.windows()) {
    windows.push(await page.evaluate(readWindowState).catch((error) => ({ error: String(error) })))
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
  console.log(`[fleet-gate] ${label} never became ready: ${JSON.stringify(windows).slice(0, 600)}`)
  console.log(
    `[fleet-gate] console errors: ${JSON.stringify(consoleErrors.slice(-5)).slice(0, 600)}`
  )
  console.log(`[fleet-gate] stderr tail: ${JSON.stringify(stderrTail.slice(-8)).slice(0, 800)}`)
  throw new Error(`${label} not session-ready after ${READY_TIMEOUT_MS / 1000}s (${stem}.json)`)
}
