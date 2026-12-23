#!/usr/bin/env node
// Smoke-tests the installed, running Quibo.app over CDP. See README.md beside this file.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'
import { describeCdpError } from '../../../config/scripts/quibo-cdp-smoke.mjs'
import { waitUntilReady } from '../../../config/scripts/quibo-cdp-smoke-ready.mjs'
import { waitForPageTarget } from '../../../config/scripts/quibo-cdp-smoke-targets.mjs'
import { stopWatchingAnnouncements } from './announcements.mjs'
import { CHECKS } from './checks.mjs'
import { describeOpenDialog, findOpenDialog } from './dialogs.mjs'
import { waitForStableShell } from './shell-ready.mjs'
import { openSidebar } from './shell-state.mjs'

const USAGE = `Usage: pnpm smoke:real-app [--port 9229] [--app <path to Quibo.app>] [--out-dir <dir>]
  [--timeout-ms 30000] [--settle-ms 1000]`
// Errors this soon after the page started belong to Home, which is the first screen.
const STARTUP_MS = 30_000

function parseOptions(argv) {
  const { values } = parseArgs({
    args: argv.filter((arg) => arg !== '--'),
    options: {
      port: { type: 'string', default: '9229' },
      app: { type: 'string' },
      'out-dir': { type: 'string' },
      'timeout-ms': { type: 'string', default: '30000' },
      'settle-ms': { type: 'string', default: '1000' },
      help: { type: 'boolean', short: 'h', default: false }
    }
  })
  const number = (name, max) => {
    const value = Number(values[name])
    if (!Number.isInteger(value) || value < 1 || value > max) {
      throw new Error(`--${name} must be an integer from 1 to ${max}\n${USAGE}`)
    }
    return value
  }
  return {
    help: values.help,
    port: number('port', 65_535),
    app: values.app && resolve(values.app),
    outDir: values['out-dir'] && resolve(values['out-dir']),
    timeoutMs: number('timeout-ms', 600_000),
    settleMs: number('settle-ms', 60_000)
  }
}

async function findShellPage(browser, timeoutMs) {
  let page
  const pending = await waitUntilReady(async () => {
    for (const candidate of browser.contexts().flatMap((context) => context.pages())) {
      if (await candidate.evaluate(() => Boolean(document.querySelector('[data-quibo-shell]')))) {
        page = candidate
        return null
      }
    }
    return 'no window shows the Quibo shell'
  }, timeoutMs)
  if (pending) {
    throw new Error(pending)
  }
  return page
}

async function describeApp(page) {
  const url = page.url()
  const path = url.startsWith('file:') ? fileURLToPath(url).split('/Contents/')[0] : url
  return { path, version: await page.evaluate(() => window.api.updater.getVersion()) }
}

/** Collects page errors. Chromium replays the ones from before we attached, with their time. */
async function watchErrors(page) {
  const session = await page.context().newCDPSession(page)
  const errors = []
  for (const method of ['Runtime.exceptionThrown', 'Runtime.consoleAPICalled', 'Log.entryAdded']) {
    session.on(method, (params) => {
      const message = describeCdpError(method, params)
      if (message) {
        errors.push({ message, at: params.timestamp ?? params.entry?.timestamp ?? Date.now() })
      }
    })
  }
  await session.send('Runtime.enable')
  await session.send('Log.enable')
  return { session, errors }
}

async function saveScreenshot(session, outDir, id) {
  try {
    const { data } = await session.send('Page.captureScreenshot', { format: 'png' })
    const file = join(outDir, `${id}.png`)
    writeFileSync(file, Buffer.from(data, 'base64'), { mode: 0o600 })
    return file
  } catch (error) {
    console.error(`could not take a screenshot: ${error.message}`)
    return null
  }
}

function countRepeats(messages) {
  const counts = new Map()
  for (const message of messages) {
    counts.set(message, (counts.get(message) ?? 0) + 1)
  }
  return [...counts].map(([message, count]) => (count > 1 ? `${message} (×${count})` : message))
}

async function attemptCheck(check, context) {
  try {
    return await check.run(context)
  } catch (error) {
    return { status: 'fail', detail: error.message }
  }
}

async function runNamingDialog(check, context) {
  const result = await attemptCheck(check, context)
  if (result.status !== 'fail') {
    return result
  }
  const dialog = await findOpenDialog(context.page)
  const blocked = dialog && describeOpenDialog(dialog)
  return !blocked || result.detail === blocked
    ? result
    : { ...result, detail: `${blocked}; ${result.detail}` }
}

async function runCheck(check, context) {
  const startedAt = Date.now()
  let result = await runNamingDialog(check, context)
  const { errors, pageStartedAt, attachedAt } = context
  const own = errors.filter(
    ({ at }) =>
      at >= startedAt ||
      (check.id === 'home' &&
        (at >= attachedAt || (at >= pageStartedAt && at < pageStartedAt + STARTUP_MS)))
  )
  if (own.length > 0) {
    const detail = [
      result.status === 'fail' ? result.detail : null,
      `${own.length} console error(s)`
    ]
    result = { status: 'fail', detail: detail.filter(Boolean).join('; ') }
  }
  return {
    id: check.id,
    name: check.name,
    ...result,
    errors: countRepeats(own.map(({ message }) => message))
  }
}

async function runChecks(browser, options) {
  const { timeoutMs } = options
  const page = await findShellPage(browser, timeoutMs)
  const attachedAt = Date.now()
  const { session, errors } = await watchErrors(page)
  try {
    const announced = await waitForStableShell(page, timeoutMs)
    return await checkShell(page, { ...options, session, errors, attachedAt, announced })
  } finally {
    await stopWatchingAnnouncements(page)
  }
}

async function checkShell(page, options) {
  const { outDir, timeoutMs, settleMs, session, errors, attachedAt, announced } = options
  const app = await describeApp(page)
  console.log(`Quibo ${app.version} (${app.path})`)
  if (options.app && options.app !== app.path) {
    throw new Error(`port ${options.port} belongs to ${app.path}, not ${options.app}`)
  }
  const pageStartedAt = await page.evaluate(() => performance.timeOrigin)
  const restore = await openSidebar(page, timeoutMs)
  const checks = []
  try {
    for (const check of CHECKS) {
      const result = await runCheck(check, {
        page,
        errors,
        pageStartedAt,
        attachedAt,
        announced,
        timeoutMs,
        settleMs
      })
      if (result.status === 'fail') {
        result.screenshot = await saveScreenshot(session, outDir, check.id)
      }
      checks.push(result)
      console.log(`${result.status.toUpperCase()} ${result.name} (${result.detail})`)
      for (const message of result.errors) {
        console.log(`  ${message}`)
      }
    }
  } finally {
    await restore()
  }
  return { app, checks }
}

function createOutDir(outDir) {
  if (!outDir) {
    return mkdtempSync(join(tmpdir(), 'quibo-real-app-smoke-'))
  }
  mkdirSync(outDir, { recursive: true, mode: 0o700 })
  return outDir
}

async function main(argv) {
  const options = parseOptions(argv)
  if (options.help) {
    console.log(USAGE)
    return 0
  }
  await waitForPageTarget(options.port, options.timeoutMs)
  // noDefaults: Playwright must not change the focus or colour scheme of an app someone is using.
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${options.port}`, {
    noDefaults: true
  })
  const startedAt = new Date().toISOString()
  let report
  const outDir = createOutDir(options.outDir)
  try {
    report = await runChecks(browser, { ...options, outDir })
  } finally {
    // Only disconnects: the app was not launched by Playwright.
    await browser.close()
  }
  const count = (status) => report.checks.filter((check) => check.status === status).length
  const ok = count('fail') === 0
  const reportFile = join(outDir, 'report.json')
  writeFileSync(reportFile, `${JSON.stringify({ startedAt, ok, ...report }, null, 2)}\n`, {
    mode: 0o600
  })
  console.log(`${count('pass')} passed, ${count('fail')} failed, ${count('skip')} skipped`)
  console.log(`Report: ${reportFile}`)
  return ok ? 0 : 1
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  console.error(`smoke:real-app: ${error.message}`)
  process.exitCode = 2
}
