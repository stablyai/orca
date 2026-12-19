// Soft token and cost budgets over the usage rollup: nothing is ever stopped.
import { sampleMode } from './sample-mode.mjs'
import { budgetAlerts } from './quibo-usage.mjs'

const POLL_MS = 5 * 60_000
const SHOWN = 5

const LIMITS = {
  dayUsd: 'budgetDailyUsd',
  dayTokens: 'budgetDailyTokens',
  ticketUsd: 'budgetTicketUsd',
  ticketTokens: 'budgetTicketTokens'
}

export function describeAlert({ scope, key, metric, value, limit }) {
  const amount = (number) =>
    metric === 'usd' ? `$${number.toFixed(2)}` : `${number.toLocaleString('en-US')} tokens`
  const what = scope === 'day' ? 'Today' : `Ticket ${key}`
  return `${what}: ${amount(value)} of a ${amount(limit)} budget`
}

/**
 * Keeps the `budget` status bar item and the Inbox warning current.
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<typeof import('./usage.mjs').createUsage>} collect
 */
export function watchBudgets(orca, collect) {
  async function evaluate() {
    const limits = {}
    for (const [name, key] of Object.entries(LIMITS)) {
      limits[name] = Math.max(0, Number(await orca.settings.get(key)) || 0)
    }
    let alerts = []
    let sample = await sampleMode(orca)
    // Transcripts are only scanned once a budget is set.
    if (Object.values(limits).some((limit) => limit > 0)) {
      const usage = await collect()
      sample = usage.sample
      alerts = budgetAlerts(usage.rollup, limits)
    }
    const lines = alerts.map(describeAlert)
    const advice =
      alerts.length > 0 && (await orca.settings.get('budgetPauseAdvice')) === true
        ? 'Consider pausing the dispatcher until you have reviewed this spend.'
        : null
    await showStatus(orca, lines)
    return { lines: lines.slice(0, SHOWN), more: Math.max(0, lines.length - SHOWN), advice, sample }
  }

  let running = null
  const refresh = () => (running ??= evaluate().finally(() => (running = null)))
  const poll = () =>
    void refresh().catch((error) => orca.log(`Budgets not checked: ${error?.message}`))
  orca.panels.handle('budget', refresh)
  poll()
  setInterval(poll, POLL_MS).unref?.()
}

/** @param {import('orca/worker').OrcaWorker} orca */
async function showStatus(orca, lines) {
  if (!orca.host?.has('statusBar.update')) {
    return
  }
  try {
    await orca.host.call('statusBar.update', {
      id: 'budget',
      tone: 'warning',
      text: `Budget ${lines.length}`,
      tooltip: (lines.slice(0, SHOWN).join(' · ') || 'No budget crossed').slice(0, 256),
      visible: lines.length > 0
    })
  } catch (error) {
    orca.log(`Budget status not updated: ${error?.message}`)
  }
}
