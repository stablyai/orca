#!/usr/bin/env node
// Walks the Layout B shell (or the legacy Factory tabs) over CDP and fails on any uncaught page or
// console error, or on a screen that does not become selected. Each Layout B step waits for its data
// (up to --ready-timeout-ms); --settle-ms is only extra time to catch late errors.
// Usage: node config/scripts/quibo-cdp-smoke.mjs [--port 9229] [--out-dir <dir>] [--settle-ms 800]
//   [--ready-timeout-ms 30000] [--theme dark|light|both] [--machines 2]
// --machines 2 adds the All Machines steps, with the second computer slow and then dropped; the
// seeded engine must be started with it too. XFAIL marks a known gap, and it fails once it is fixed.
// --out-dir needs the app started with QUIBO_SMOKE_DISPLAY=1, so screenshots show a fixed machine.
// Seeded data: node config/scripts/quibo-cdp-smoke-engine.mjs --profile <dir>, then run the launch
// command it prints (hidden window, disposable HOME, mock keychain and QUIBO_SMOKE_DISPLAY=1).
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { DROP_STEPS, SLOW_STEP } from './quibo-cdp-smoke-fault-steps.mjs'
import {
  ALL_MACHINES_STEP,
  APPROVE_STEP,
  buildApproveExpression,
  buildSelectComputerExpression,
  checkReceived,
  COMPUTER_SWITCHER,
  THIS_COMPUTER_STEP
} from './quibo-cdp-smoke-machine-steps.mjs'

export const FACTORY_TABS = [
  'Needs you',
  'Pipeline',
  'Board',
  'Workers',
  'Goals',
  'Insights',
  'Org'
]

export const SMOKE_STEPS = [
  { name: 'Factory', kind: 'button', label: 'Factory' },
  ...FACTORY_TABS.map((name) => ({ name, kind: 'tab', label: name })),
  { name: 'Library', kind: 'button', label: 'Library' },
  { name: 'Workspaces', kind: 'button', label: 'Workspaces' }
]

export const LAYOUT_B_SECTIONS = [
  { id: 'home', name: 'Home', view: '[data-testid="quibo-control-room-home"]' },
  { id: 'needs-you', name: 'Needs you', view: '[data-testid="quibo-needs-you-view"]' },
  { id: 'tasks', name: 'Tasks', view: '[data-testid="quibo-tasks-view"]' },
  { id: 'agents', name: 'Agents', view: '[data-testid="quibo-agents-view"]' },
  { id: 'automations', name: 'Automations', view: '[data-rail-page]' }
]

export const SETTINGS_STEPS = [
  { name: 'Settings General', kind: 'settings', id: 'general', text: 'Workspace folder' },
  { name: 'Settings Accounts', kind: 'settings', id: 'accounts', text: 'AI Accounts' },
  {
    name: 'Settings Remote servers',
    kind: 'settings',
    id: 'remote-hosts',
    text: 'Remote Quibo servers'
  }
]

export const LAYOUT_B_STEPS = [
  { name: 'Org rail', kind: 'org' },
  ...LAYOUT_B_SECTIONS.map((section) => ({ ...section, kind: 'nav' })),
  ...SETTINGS_STEPS
]

export function layoutBSteps(machines) {
  if (machines < 2) {
    return LAYOUT_B_STEPS
  }
  return [
    ...LAYOUT_B_STEPS.filter((step) => step.kind !== 'settings'),
    // First, because it reloads the page.
    SLOW_STEP,
    ALL_MACHINES_STEP,
    APPROVE_STEP,
    ...DROP_STEPS,
    // Back before Settings and the next theme pass, or both would use the second computer.
    THIS_COMPUTER_STEP,
    ...SETTINGS_STEPS
  ]
}

// Null until either shell has mounted, so a cold start is not mistaken for the legacy layout.
export const DETECT_LAYOUT_EXPRESSION = `(() => {
  if (document.querySelector('[data-quibo-shell]')) return 'b'
  const label = (node) => (node.getAttribute('aria-label') || node.textContent || '').trim()
  const buttons = [...document.querySelectorAll('button, [role="button"]')]
  return buttons.some((node) => label(node) === 'Factory') ? 'factory' : null
})()`

export const SMOKE_DISPLAY_EXPRESSION = `Boolean(window.api?.e2e?.getConfig().smokeDisplay)`

export const SMOKE_VIEWPORT = { width: 1400, height: 900 }
const THEMES = ['dark', 'light']
const POLL_MS = 100

export function themesFor(theme) {
  if (theme === 'both') {
    return THEMES
  }
  return theme ? [theme] : [undefined]
}

export function parseSmokeArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      port: { type: 'string', default: '9229' },
      'out-dir': { type: 'string' },
      'settle-ms': { type: 'string', default: '800' },
      'ready-timeout-ms': { type: 'string', default: '30000' },
      theme: { type: 'string' },
      machines: { type: 'string', default: '1' }
    }
  })
  const port = Number(values.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`--port must be an integer from 1 to 65535, got "${values.port}"`)
  }
  const settleMs = Number(values['settle-ms'])
  if (!Number.isInteger(settleMs) || settleMs < 0) {
    throw new Error(`--settle-ms must be a non-negative integer, got "${values['settle-ms']}"`)
  }
  const readyTimeoutMs = Number(values['ready-timeout-ms'])
  if (!Number.isInteger(readyTimeoutMs) || readyTimeoutMs < 1) {
    throw new Error(
      `--ready-timeout-ms must be a positive integer, got "${values['ready-timeout-ms']}"`
    )
  }
  if (values.theme !== undefined && ![...THEMES, 'both'].includes(values.theme)) {
    throw new Error(`--theme must be dark, light or both, got "${values.theme}"`)
  }
  if (!['1', '2'].includes(values.machines)) {
    throw new Error(`--machines must be 1 or 2, got "${values.machines}"`)
  }
  return {
    port,
    outDir: values['out-dir'],
    settleMs,
    readyTimeoutMs,
    theme: values.theme,
    machines: Number(values.machines)
  }
}

export async function listTargets(port, fetchImpl = fetch) {
  let response
  try {
    response = await fetchImpl(`http://127.0.0.1:${port}/json/list`)
  } catch (error) {
    throw new Error(
      `could not reach CDP on port ${port} (${error.message}); start Quibo with --remote-debugging-port=${port}`
    )
  }
  if (!response.ok) {
    throw new Error(`CDP /json/list on port ${port} returned HTTP ${response.status}`)
  }
  return response.json()
}

export function pickPageTarget(targets, port) {
  const page = targets.find(
    (target) =>
      target.type === 'page' &&
      typeof target.webSocketDebuggerUrl === 'string' &&
      !String(target.url ?? '').startsWith('devtools://')
  )
  if (!page) {
    throw new Error(`no app page target on CDP port ${port}; is Quibo running?`)
  }
  return page
}

function remoteText(arg) {
  if (arg.value !== undefined) {
    return typeof arg.value === 'string' ? arg.value : JSON.stringify(arg.value)
  }
  return arg.description ?? arg.unserializableValue ?? arg.type ?? 'unknown'
}

export function describeCdpError(method, params = {}) {
  if (method === 'Runtime.exceptionThrown') {
    const details = params.exceptionDetails ?? {}
    const where = details.url ? ` (${details.url}:${details.lineNumber ?? '?'})` : ''
    return `uncaught exception: ${details.exception?.description ?? details.text ?? 'unknown'}${where}`
  }
  if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
    return `console.error: ${(params.args ?? []).map(remoteText).join(' ')}`
  }
  if (method === 'Log.entryAdded' && params.entry?.level === 'error') {
    const url = params.entry.url ? ` (${params.entry.url})` : ''
    return `log error: ${params.entry.text}${url}`
  }
  return null
}

export function createErrorLog() {
  const entries = []
  return {
    entries,
    add(message, step) {
      entries.push({ step, message })
    }
  }
}

const VISIBLE_TEXT_EXPRESSION = `[
  document.body.innerText,
  ...[...document.querySelectorAll('input, textarea')].flatMap((node) => [node.value, node.placeholder]),
  ...[...document.querySelectorAll('[title], [aria-label]')].flatMap((node) => [
    node.title,
    node.getAttribute('aria-label')
  ])
].filter(Boolean).join('\\n')`

export function realMachineStrings() {
  const names = [homedir(), hostname(), hostname().replace(/\.local$/i, '')]
  if (process.platform === 'darwin') {
    try {
      names.push(
        execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], { encoding: 'utf8' }).trim()
      )
    } catch {
      // No friendly name set: the hostname still applies.
    }
  }
  return [...new Set(names)].filter(Boolean)
}

/** Kinds of real machine data in the page text; never the values, since the log may be shared. */
export function findMachineDataLeaks(text, machineStrings) {
  const haystack = text.toLowerCase()
  const leaks = machineStrings.some((value) => haystack.includes(value.toLowerCase()))
    ? ['this computer’s name or home path']
    : []
  const emails = text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []
  if (emails.some((email) => !email.toLowerCase().endsWith('@example.com'))) {
    leaks.push('an email address')
  }
  return leaks
}

function layoutBTargetSelector(step) {
  if (step.kind === 'machine') {
    return COMPUTER_SWITCHER
  }
  return step.kind === 'org'
    ? '[data-testid^="quibo-org-tile-"]'
    : `[data-testid="quibo-nav-${step.id}"]`
}

const PENDING_TARGET = {
  org: 'no org tile rendered',
  machine: 'computer switcher not found'
}

const settingsRow = (step) => `document.querySelector('[data-testid="settings-page-${step.id}"]')`

// Evaluates to null once the step can be clicked, otherwise to what it is still waiting for.
export function buildTargetPendingExpression(step) {
  if (step.kind === 'settings') {
    return `${settingsRow(step)} || document.querySelector('button[aria-label="Settings"]')
      ? null
      : 'Settings button not found'`
  }
  return `(() => {
    const failed = document.querySelector('[data-quibo-orgs-error]')
    if (failed) return 'orgs failed to load: ' + failed.textContent.trim()
    if (document.querySelector('[data-quibo-org-rail][aria-busy="true"]')) return 'orgs still loading'
    return document.querySelector(${JSON.stringify(layoutBTargetSelector(step))})
      ? null
      : ${JSON.stringify(PENDING_TARGET[step.kind] ?? `${step.name} nav item not found`)}
  })()`
}

// Evaluates to null once the step is selected with its data loaded, otherwise to what is pending.
export function buildScreenPendingExpression(step) {
  if (step.kind === 'settings') {
    return `(() => {
      if (!(${buildSelectedExpression(step)})) return 'did not become selected'
      return document.body.innerText.includes(${JSON.stringify(step.text)}) ? null : 'page not rendered'
    })()`
  }
  return `(() => {
    if (!(${buildSelectedExpression(step)})) return 'did not become selected'
    const main = document.querySelector('[data-quibo-shell] main')
    if (!main) return 'shell content not rendered'
    const failed = main.querySelector('[data-quibo-orgs-error]')
    if (failed) return 'orgs failed to load: ' + failed.textContent.trim()
    if (main.getAttribute('aria-busy') === 'true') return 'org data still loading'
    const viewSelector = ${JSON.stringify(step.view ?? null)}
    const shown = (node) => node.checkVisibility()
    if (viewSelector && ![...main.querySelectorAll(viewSelector)].some(shown)) return 'view not rendered'
    const busy = [...main.querySelectorAll('[aria-busy="true"]')].find(shown)
    if (!busy) {
      const text = '\\n' + main.innerText.replace(/\\s*\\n\\s*/g, '\\n') + '\\n'
      const missing =
        ${JSON.stringify(step.lines ?? [])}.find((line) => !text.includes('\\n' + line + '\\n')) ??
        ${JSON.stringify(step.texts ?? [])}.find((want) => !text.includes(want))
      if (missing) return 'not on screen: ' + missing.replace('\\n', ' ')
      const left = ${JSON.stringify(step.gone ?? [])}.find((line) => text.includes(line))
      return left ? 'still on screen: ' + left : null
    }
    return 'still loading: ' + (busy.getAttribute('aria-label') || busy.dataset.testid || busy.tagName.toLowerCase())
  })()`
}

export function buildClickExpression(step) {
  if (step.kind === 'settings') {
    return `(async () => {
      if (!${settingsRow(step)}) document.querySelector('button[aria-label="Settings"]')?.click()
      const until = Date.now() + 10_000
      while (!${settingsRow(step)}) {
        if (Date.now() > until) return false
        await new Promise((resolve) => setTimeout(resolve, ${POLL_MS}))
      }
      ${settingsRow(step)}.click()
      return true
    })()`
  }
  if (step.kind === 'machine') {
    return buildSelectComputerExpression(step)
  }
  if (step.kind === 'approve') {
    return buildApproveExpression(step)
  }
  if (step.kind === 'org' || step.kind === 'nav') {
    return `(() => {
      const hit = document.querySelector(${JSON.stringify(layoutBTargetSelector(step))})
      if (!hit) return false
      hit.click()
      return true
    })()`
  }
  const { kind, label } = step
  const selector = kind === 'tab' ? '[role="tab"]' : 'button, [role="button"]'
  return `(() => {
    const want = ${JSON.stringify(label)}
    const exact = ${JSON.stringify(kind === 'button')}
    const hit = [...document.querySelectorAll(${JSON.stringify(selector)})].find((node) => {
      const text = (node.getAttribute('aria-label') || node.textContent || '').trim()
      return exact ? text === want : text.startsWith(want)
    })
    if (!hit) return false
    // Radix tabs select on mousedown, so a bare click() leaves the old tab showing.
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      const Event = type.startsWith('pointer') ? PointerEvent : MouseEvent
      hit.dispatchEvent(new Event(type, { bubbles: true, cancelable: true, button: 0 }))
    }
    hit.click()
    return true
  })()`
}

export function buildSelectedExpression(step) {
  if (step.kind === 'settings') {
    return `${settingsRow(step)}?.getAttribute('aria-current') === 'page'`
  }
  if (step.kind === 'machine') {
    return `document.querySelector(${JSON.stringify(COMPUTER_SWITCHER)})?.textContent.endsWith(${JSON.stringify(`· ${step.subtitle}`)})`
  }
  if (['org', 'nav', 'approve'].includes(step.kind)) {
    const want = step.kind === 'org' ? 'true' : 'page'
    return `document.querySelector(${JSON.stringify(layoutBTargetSelector(step))})?.getAttribute('aria-current') === ${JSON.stringify(want)}`
  }
  return step.kind === 'tab' ? buildSelectedTabExpression(step.label) : 'true'
}

export function buildSelectedTabExpression(label) {
  return `[...document.querySelectorAll('[role="tab"][aria-selected="true"]')].some((node) =>
    (node.textContent || '').trim().startsWith(${JSON.stringify(label)}))`
}

export function buildThemeExpression(theme) {
  return `(async () => {
    const store = window.__store
    if (!store) return 'no __store: run a dev build or set VITE_EXPOSE_STORE'
    await store.getState().updateSettings({ theme: ${JSON.stringify(theme)} })
    await new Promise((resolve) => setTimeout(resolve, 300))
    return document.documentElement.classList.contains(${JSON.stringify(theme)}) ? 'ok' : 'theme class not applied'
  })()`
}

export function openCdpSession(url, WebSocketImpl = WebSocket) {
  const socket = new WebSocketImpl(url)
  const pending = new Map()
  const listeners = new Set()
  let nextId = 1

  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    if (message.id !== undefined) {
      const waiter = pending.get(message.id)
      if (!waiter) {
        return
      }
      pending.delete(message.id)
      if (message.error) {
        waiter.reject(new Error(`${waiter.method}: ${message.error.message}`))
      } else {
        waiter.resolve(message.result ?? {})
      }
      return
    }
    for (const listener of listeners) {
      listener(message.method, message.params ?? {})
    }
  })
  socket.addEventListener('close', () => {
    for (const waiter of pending.values()) {
      waiter.reject(new Error('CDP socket closed'))
    }
    pending.clear()
  })

  const opened = new Promise((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true })
    socket.addEventListener('error', () => reject(new Error(`could not open CDP socket ${url}`)), {
      once: true
    })
  })

  return {
    opened,
    send(method, params = {}) {
      const id = nextId++
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject, method })
        socket.send(JSON.stringify({ id, method, params }))
      })
    },
    onEvent(listener) {
      listeners.add(listener)
    },
    close() {
      socket.close()
    }
  }
}

async function evaluate(session, expression) {
  const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true
  })
  if (exceptionDetails) {
    throw new Error(
      `evaluate failed: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`
    )
  }
  return result.value
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Resolves to null when `check` stops reporting something pending, or to a timeout message.
export async function waitUntilReady(check, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let pending = 'no answer from the page'
  while (Date.now() < deadline) {
    let timer
    const expired = new Promise((resolve) => {
      timer = setTimeout(() => resolve(pending), deadline - Date.now())
    })
    try {
      pending = await Promise.race([check(), expired])
    } catch (error) {
      // A reload during a cold start destroys the page context mid-check.
      pending = error.message
    } finally {
      clearTimeout(timer)
    }
    if (pending === null) {
      return null
    }
    await sleep(POLL_MS)
  }
  return `not ready after ${timeoutMs} ms: ${pending}`
}

async function runLayoutBStep(session, step, readyTimeoutMs) {
  if (step.run) {
    try {
      return await step.run({
        evaluate: (expression) => evaluate(session, expression),
        reload: () => session.send('Page.reload'),
        waitUntilReady,
        timeoutMs: readyTimeoutMs
      })
    } catch (error) {
      return error.message
    }
  }
  const blocked = await waitUntilReady(
    () => evaluate(session, buildTargetPendingExpression(step)),
    readyTimeoutMs
  )
  if (blocked) {
    return blocked
  }
  if ((await evaluate(session, buildClickExpression(step))) !== true) {
    return 'not found'
  }
  const pending = await waitUntilReady(
    () => evaluate(session, buildScreenPendingExpression(step)),
    readyTimeoutMs
  )
  return step.kind === 'approve'
    ? checkReceived((expression) => evaluate(session, expression), step, pending)
    : pending
}

async function runFactoryStep(session, step, settleMs) {
  if ((await evaluate(session, buildClickExpression(step))) !== true) {
    return 'not found'
  }
  await sleep(settleMs)
  const selected = (await evaluate(session, buildSelectedExpression(step))) === true
  return selected ? null : 'did not become selected'
}

/** An expected failure that passes counts as failed, so its mark goes when the gap is fixed. */
function judgeStep(step, failure) {
  if (!step.expectedFailure) {
    return { ok: !failure, verdict: failure ? 'FAIL' : 'PASS', detail: failure }
  }
  return failure
    ? { ok: true, verdict: 'XFAIL', detail: `${step.expectedFailure}; ${failure}` }
    : { ok: false, verdict: 'FAIL', detail: 'passes now: remove its expectedFailure' }
}

export async function runSmoke({
  port,
  outDir,
  settleMs,
  readyTimeoutMs,
  theme,
  machines = 1,
  log = console.log,
  fetchImpl = fetch,
  connect = openCdpSession,
  machineStrings = realMachineStrings()
}) {
  const target = pickPageTarget(await listTargets(port, fetchImpl), port)
  const session = connect(target.webSocketDebuggerUrl)
  const errorLog = createErrorLog()
  let currentStep = 'attach'
  let ignoreErrors = null
  session.onEvent((method, params) => {
    const message = describeCdpError(method, params)
    if (message && !ignoreErrors?.test(message)) {
      errorLog.add(message, currentStep)
    }
  })

  const steps = []
  try {
    await session.opened
    await session.send('Runtime.enable')
    await session.send('Log.enable')
    await session.send('Emulation.setDeviceMetricsOverride', {
      ...SMOKE_VIEWPORT,
      deviceScaleFactor: 1,
      mobile: false
    })
    let layout = null
    const shellPending = await waitUntilReady(async () => {
      layout = await evaluate(session, DETECT_LAYOUT_EXPRESSION)
      return layout ? null : 'app shell not rendered'
    }, readyTimeoutMs)
    if (shellPending) {
      throw new Error(shellPending)
    }
    const synthetic = (await evaluate(session, SMOKE_DISPLAY_EXPRESSION)) === true
    if (outDir) {
      if (!synthetic) {
        throw new Error(
          'screenshots would show this computer’s real name and paths; start Quibo with QUIBO_SMOKE_DISPLAY=1'
        )
      }
      mkdirSync(outDir, { recursive: true })
    }
    const smokeSteps = layout === 'b' ? layoutBSteps(machines) : SMOKE_STEPS
    log(`Layout: ${layout === 'b' ? 'Layout B' : 'Factory'}`)
    for (const pass of themesFor(theme)) {
      if (pass) {
        currentStep = `theme ${pass}`
        const applied = await evaluate(session, buildThemeExpression(pass))
        steps.push({ name: currentStep, ok: applied === 'ok' })
        log(
          `${applied === 'ok' ? 'PASS' : 'FAIL'} ${currentStep}${applied === 'ok' ? '' : ` (${applied})`}`
        )
      }
      for (const step of smokeSteps) {
        currentStep = pass ? `${pass} ${step.name}` : step.name
        ignoreErrors = step.ignoreErrors ?? null
        let failure
        if (layout === 'b') {
          failure = await runLayoutBStep(session, step, readyTimeoutMs)
          await sleep(settleMs)
        } else {
          failure = await runFactoryStep(session, step, settleMs)
        }
        const result = judgeStep(step, failure)
        steps.push({ name: currentStep, ok: result.ok })
        log(`${result.verdict} ${currentStep}${result.detail ? ` (${result.detail})` : ''}`)
        const leaks = synthetic
          ? findMachineDataLeaks(await evaluate(session, VISIBLE_TEXT_EXPRESSION), machineStrings)
          : []
        for (const leak of leaks) {
          errorLog.add(`real machine data on screen: ${leak}`, currentStep)
        }
        if (outDir && leaks.length === 0) {
          const { data } = await session.send('Page.captureScreenshot', { format: 'png' })
          const prefix = pass ? `${pass}-` : ''
          const file = join(outDir, `${prefix}${step.name.toLowerCase().replace(/\s+/g, '-')}.png`)
          writeFileSync(file, Buffer.from(data, 'base64'))
        }
      }
    }
  } finally {
    await session.send('Emulation.clearDeviceMetricsOverride').catch(() => {})
    session.close()
  }

  for (const error of errorLog.entries) {
    log(`ERROR [${error.step}] ${error.message}`)
  }
  const failedSteps = steps.filter((step) => !step.ok).map((step) => step.name)
  return {
    steps,
    errors: errorLog.entries,
    ok: failedSteps.length === 0 && errorLog.entries.length === 0
  }
}

async function main(argv) {
  let options
  try {
    options = parseSmokeArgs(argv)
  } catch (error) {
    console.error(`quibo-cdp-smoke: ${error.message}`)
    return 2
  }
  try {
    const result = await runSmoke(options)
    console.log(result.ok ? 'Smoke passed: all screens loaded with no errors.' : 'Smoke failed.')
    return result.ok ? 0 : 1
  } catch (error) {
    console.error(`quibo-cdp-smoke: ${error.message}`)
    return 2
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2))
}
