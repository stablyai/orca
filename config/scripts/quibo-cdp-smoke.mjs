#!/usr/bin/env node
// Walks the Layout B shell (or the legacy Factory tabs) over CDP and fails on any uncaught page or
// console error, or on a screen that does not become selected.
// Usage: node config/scripts/quibo-cdp-smoke.mjs [--port 9229] [--out-dir <dir>] [--settle-ms 800]
//   [--theme dark|light|both]
// Seeded data: node config/scripts/quibo-cdp-smoke-engine.mjs --profile <dir>, then start the dev
// build with ORCA_DEV_USER_DATA_PATH=<dir> ORCA_BACKGROUND_LAUNCH=1 (pnpm dev:background).
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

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
  { id: 'home', name: 'Home' },
  { id: 'needs-you', name: 'Needs you' },
  { id: 'tasks', name: 'Tasks' },
  { id: 'agents', name: 'Agents' },
  { id: 'automations', name: 'Automations' }
]

export const LAYOUT_B_STEPS = [
  { name: 'Org rail', kind: 'org' },
  ...LAYOUT_B_SECTIONS.map(({ id, name }) => ({ name, kind: 'nav', id }))
]

export const DETECT_LAYOUT_EXPRESSION = `document.querySelector('[data-quibo-shell]') ? 'b' : 'factory'`

export const SMOKE_VIEWPORT = { width: 1400, height: 900 }
const THEMES = ['dark', 'light']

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
      theme: { type: 'string' }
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
  if (values.theme !== undefined && ![...THEMES, 'both'].includes(values.theme)) {
    throw new Error(`--theme must be dark, light or both, got "${values.theme}"`)
  }
  return { port, outDir: values['out-dir'], settleMs, theme: values.theme }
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

function layoutBTargetSelector(step) {
  return step.kind === 'org'
    ? '[data-testid^="quibo-org-tile-"]'
    : `[data-testid="quibo-nav-${step.id}"]`
}

export function buildClickExpression(step) {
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
  if (step.kind === 'org' || step.kind === 'nav') {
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

export async function runSmoke({
  port,
  outDir,
  settleMs,
  theme,
  log = console.log,
  fetchImpl = fetch,
  connect = openCdpSession
}) {
  const target = pickPageTarget(await listTargets(port, fetchImpl), port)
  const session = connect(target.webSocketDebuggerUrl)
  const errorLog = createErrorLog()
  let currentStep = 'attach'
  session.onEvent((method, params) => {
    const message = describeCdpError(method, params)
    if (message) {
      errorLog.add(message, currentStep)
    }
  })

  const steps = []
  if (outDir) {
    mkdirSync(outDir, { recursive: true })
  }
  try {
    await session.opened
    await session.send('Runtime.enable')
    await session.send('Log.enable')
    await session.send('Emulation.setDeviceMetricsOverride', {
      ...SMOKE_VIEWPORT,
      deviceScaleFactor: 1,
      mobile: false
    })
    const layout = await evaluate(session, DETECT_LAYOUT_EXPRESSION)
    const smokeSteps = layout === 'b' ? LAYOUT_B_STEPS : SMOKE_STEPS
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
        const clicked = (await evaluate(session, buildClickExpression(step))) === true
        await sleep(settleMs)
        const selected =
          clicked && (await evaluate(session, buildSelectedExpression(step))) === true
        steps.push({ name: currentStep, ok: selected })
        const reason = !clicked ? ' (not found)' : selected ? '' : ' (did not become selected)'
        log(`${selected ? 'PASS' : 'FAIL'} ${currentStep}${reason}`)
        if (outDir) {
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
