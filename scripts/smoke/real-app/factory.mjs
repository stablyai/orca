// Selects each Factory tab and reads what it shows. It presses nothing inside a tab.
import { readFileSync } from 'node:fs'
import { sleep, waitUntilReady } from '../../../config/scripts/quibo-cdp-smoke-ready.mjs'
import { fail, openSection, pass, skip } from './check-helpers.mjs'

const FACTORY_VIEW = '[data-testid="quibo-factory-view"]'

// Only English has these texts; the app shows them in every language.
const { shell } = JSON.parse(
  readFileSync(new URL('../../../src/renderer/src/i18n/quibo/en.json', import.meta.url), 'utf8')
).quibo

/** The source of a pattern that matches the whole text, with anything in its placeholders. */
function textPattern(key) {
  const text = key.split('.').reduce((node, part) => node?.[part], shell)
  if (typeof text !== 'string') {
    throw new Error(
      `quibo.shell.${key} is not in en.json: update scripts/smoke/real-app/factory.mjs`
    )
  }
  const parts = text.split(/\{\{\w+\}\}/)
  return `^${parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+')}$`
}

const NEEDS_UPDATE = ['costs.engineNeedsUpdate', 'costs.computerNeedsUpdate']
const ERRORS = [
  'couldNotReach',
  'factory.engineOffline',
  'factory.runsUnread',
  'drawer.unread',
  'costs.unavailable',
  'evals.unavailable',
  'factoryHealth.failuresUnread',
  'factoryHealth.unread',
  'factoryHealth.noReadings',
  'factoryHealth.noAnswer'
].map(textPattern)

/** `part` is what each computer has of its own; without it the whole tab is one part. */
const TABS = [
  {
    id: 'pipeline',
    name: 'Board',
    data: '[data-testid="quibo-pipeline-row"]',
    known: ['factory.empty']
  },
  {
    id: 'runs',
    name: 'Runs',
    data: '[data-testid="quibo-pipeline-row"]',
    known: ['factory.runsEmpty', 'costs.computerNeedsUpdate']
  },
  {
    id: 'costs',
    name: 'Costs',
    part: 'section',
    data: '[data-testid="quibo-costs-totals"]',
    known: ['costs.empty', 'costs.emptyPeriod', ...NEEDS_UPDATE]
  },
  {
    id: 'evals',
    name: 'Self-evals',
    part: 'section',
    data: '[data-testid="quibo-evals-totals"]',
    known: ['evals.empty', 'evals.emptyPeriod', ...NEEDS_UPDATE]
  },
  {
    id: 'health',
    name: 'Health',
    data: '[data-testid="quibo-health-computer"]',
    known: NEEDS_UPDATE
  }
].map((tab) => ({ ...tab, known: tab.known.map(textPattern) }))

function selectTab({ view, id }) {
  const trigger = document.querySelector(`${view} [role="tab"][id$="-trigger-${id}"]`)
  // Radix selects on mousedown, not on click. A scripted one does not move the focus.
  trigger?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  return Boolean(trigger)
}

/** One of { pending }, { error } or { shown }. */
function readTab({ view, id, part, data, known, errors }) {
  const trigger = document.querySelector(`${view} [role="tab"][id$="-trigger-${id}"]`)
  if (trigger?.getAttribute('aria-selected') !== 'true') {
    return { pending: 'did not become selected' }
  }
  const panel = document.querySelector(`${view} [role="tabpanel"][id$="-content-${id}"]`)
  if (!panel?.checkVisibility() || !panel.firstElementChild) {
    return { pending: 'content not rendered' }
  }
  const text = (node) => node.textContent.replace(/\s+/g, ' ').trim()
  const matches = (patterns, title) => patterns.some((pattern) => new RegExp(pattern).test(title))
  const titlesIn = (node) =>
    [
      ...node.querySelectorAll(
        '[role="status"] > .font-medium, [data-testid="quibo-health-problems"] .font-medium, .text-sm.font-medium'
      )
    ].map(text)
  const alert = panel.querySelector('[role="alert"]')
  const error = alert ? text(alert) : titlesIn(panel).find((title) => matches(errors, title))
  if (error) {
    return { error: `shows an error: ${error}` }
  }
  // A loading status is empty for its first moments, before its spinner appears.
  const loading = panel.querySelector(
    '[aria-busy="true"], [role="status"]:empty, [role="status"] .loading-spinner'
  )
  if (loading) {
    const status = loading.closest('[role="status"]') ?? loading
    return { pending: `still loading: ${text(status).slice(0, 80) || 'no text yet'}` }
  }
  const parts = part ? [...panel.querySelectorAll(part)] : [panel]
  const shown = parts.map((node) =>
    node.querySelector(data) ? 'data' : titlesIn(node).find((title) => matches(known, title))
  )
  return shown.length > 0 && shown.every(Boolean)
    ? { shown: [...new Set(shown)].join(', ') }
    : { pending: 'shows neither data nor a known empty state' }
}

async function checkTab({ page, errors, timeoutMs, settleMs }, tab) {
  const errorsBefore = errors.length
  const target = { view: FACTORY_VIEW, errors: ERRORS, ...tab }
  if (!(await page.evaluate(selectTab, target))) {
    return { error: 'tab not found' }
  }
  let reading = {}
  const pending = await waitUntilReady(async () => {
    reading = await page.evaluate(readTab, target)
    return reading.pending ?? null
  }, timeoutMs)
  await sleep(settleMs)
  // Read again for an error that came late; a refresh that runs by then is fine.
  const late = await page.evaluate(readTab, target)
  const found = [pending ?? reading.error ?? late.error]
  if (errors.length > errorsBefore) {
    found.push('console error while it was open')
  }
  const error = found.filter(Boolean).join(', ')
  return error ? { error } : { shown: reading.shown }
}

export async function checkFactory(context) {
  const { page, timeoutMs } = context
  const hasOrg = await page.evaluate(() =>
    Boolean(document.querySelector('[data-testid^="quibo-org-tile-"][aria-current="true"]'))
  )
  if (!hasOrg) {
    return skip('no organisation is selected')
  }
  const closed = await openSection(page, 'factory', FACTORY_VIEW, timeoutMs)
  if (closed) {
    // Factory opens on its first tab.
    return fail(`${TABS[0].name}: ${closed}`)
  }
  const results = []
  for (const tab of TABS) {
    results.push({ name: tab.name, ...(await checkTab(context, tab)) })
  }
  const failed = results.filter(({ error }) => error)
  return failed.length > 0
    ? fail(failed.map(({ name, error }) => `${name}: ${error}`).join('; '))
    : pass(results.map(({ name, shown }) => `${name}: ${shown}`).join('; '))
}
