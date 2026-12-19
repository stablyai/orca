// Soft token and cost tiers over the usage rollup: nothing is ever stopped.
import { sampleMode } from './sample-mode.mjs'
import { budgetAlerts, modelAdvice, parseTiers } from './quibo-usage.mjs'

const POLL_MS = 5 * 60_000
const SHOWN = 5

const LIMITS = {
  dayUsd: 'budgetDailyUsd',
  dayTokens: 'budgetDailyTokens',
  ticketUsd: 'budgetTicketUsd',
  ticketTokens: 'budgetTicketTokens'
}

export function describeAlert({ scope, key, metric, value, tier }) {
  const amount = (number) =>
    metric === 'usd' ? `$${number.toFixed(2)}` : `${number.toLocaleString('en-US')} tokens`
  const what = scope === 'day' ? 'Today' : `Ticket ${key}`
  return `${what}: ${amount(value)} crossed the ${tier.name} tier (${amount(tier.at)})`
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
      limits[name] = parseTiers(String((await orca.settings.get(key)) ?? ''))
    }
    let alerts = []
    let routes = []
    let sample = await sampleMode(orca)
    // Transcripts are only scanned once a budget is set.
    if (Object.values(limits).some((tiers) => tiers.length > 0)) {
      const usage = await collect()
      sample = usage.sample
      alerts = budgetAlerts(usage.rollup, limits)
      const models = String((await orca.settings.get('budgetCheaperModels')) ?? '')
      routes = modelAdvice(alerts, usage.flows, models)
    }
    const lines = alerts.map(describeAlert)
    const advice =
      alerts.length > 0 && (await orca.settings.get('budgetPauseAdvice')) === true
        ? 'Consider pausing the dispatcher until you have reviewed this spend.'
        : null
    await showStatus(orca, lines)
    return {
      lines: lines.slice(0, SHOWN),
      more: Math.max(0, lines.length - SHOWN),
      routes: routes.slice(0, SHOWN),
      advice,
      sample
    }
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
