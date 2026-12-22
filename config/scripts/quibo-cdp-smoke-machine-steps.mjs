// The CDP smoke steps that need the second fake computer (quibo-cdp-smoke-computer.mjs).
const POLL_MS = 100
const NEEDS_YOU_NAV = '[data-testid="quibo-nav-needs-you"]'
export const HOME_VIEW = '[data-testid="quibo-control-room-home"]'
export const COMPUTER_SWITCHER = '[data-testid="quibo-computer-switcher"]'

export const THIS_COMPUTER_STEP = {
  name: 'This computer',
  kind: 'machine',
  label: 'This computer',
  subtitle: 'Local',
  view: HOME_VIEW
}

/** Totals over both seeded computers: 6 tickets on this one plus 4 on the second. */
export const ALL_MACHINES_STEP = {
  name: 'All Machines',
  kind: 'machine',
  label: 'All Machines',
  subtitle: '2 computers',
  view: HOME_VIEW,
  lines: [
    'Needs you\n3',
    '10 total',
    'In progress\n3',
    'Needs review\n3',
    'Not started\n2',
    'Done\n2',
    '8 open',
    'Machine health · smoke mac',
    'Machine health · smoke mini'
  ],
  texts: ['All Machines (2)', 'Merge PR #42 into main', 'Merge PR #77 into main']
}

/** Approves the second computer's item, then asks that computer what it received. */
export const APPROVE_STEP = {
  name: 'Approve on second machine',
  kind: 'approve',
  id: 'needs-you',
  view: '[data-testid="quibo-needs-you-view"]',
  item: 'Merge PR #77 into main',
  computer: 'smoke mini',
  lines: ['Approved.', 'Merge PR #42 into main'],
  gone: ['Merge PR #77 into main'],
  environmentId: 'smoke-mini',
  received: [{ orgName: 'Globex Labs', approvalId: 'ga1', decision: 'approved' }]
}

export function buildSelectComputerExpression(step) {
  return `(async () => {
    document.querySelector('[data-testid="quibo-nav-home"]')?.click()
    // Radix menus open on pointerdown, not on click.
    document.querySelector(${JSON.stringify(COMPUTER_SWITCHER)}).dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })
    )
    const until = Date.now() + 10_000
    for (;;) {
      const hit = [...document.querySelectorAll('[role="menuitem"]')].find((node) =>
        node.textContent.trim().startsWith(${JSON.stringify(step.label)}))
      if (hit) {
        hit.click()
        return true
      }
      if (Date.now() > until) return false
      await new Promise((resolve) => setTimeout(resolve, ${POLL_MS}))
    }
  })()`
}

export function buildApproveExpression(step) {
  return `(async () => {
    document.querySelector(${JSON.stringify(NEEDS_YOU_NAV)}).click()
    const isApprove = (node) => node.textContent.trim() === 'Approve'
    const until = Date.now() + 10_000
    for (;;) {
      let row = [...document.querySelectorAll(${JSON.stringify(`${step.view} p`)})].find(
        (node) => node.textContent.trim() === ${JSON.stringify(step.item)})
      while (row && ![...row.querySelectorAll('button')].some(isApprove)) row = row.parentElement
      if (row?.textContent.includes(${JSON.stringify(step.computer)})) {
        [...row.querySelectorAll('button')].find(isApprove).click()
        return true
      }
      if (Date.now() > until) return false
      await new Promise((resolve) => setTimeout(resolve, ${POLL_MS}))
    }
  })()`
}

/** The fake computer's plain HTTP controls share the port of its pairing. */
export async function computerUrl(evaluate, environmentId) {
  const endpoint = await evaluate(
    `window.__store?.getState().runtimeEnvironments
      ?.find((env) => env.id === ${JSON.stringify(environmentId)})?.endpoints[0].endpoint`
  )
  if (!endpoint) {
    throw new Error('second computer is not paired')
  }
  return endpoint.replace(/^ws/, 'http')
}

export async function checkReceived(evaluate, step, pending) {
  const url = await computerUrl(evaluate, step.environmentId)
  const { received } = await (await fetch(url)).json()
  // Reseeds the fake, so the next theme pass or smoke run finds the approval pending again.
  await fetch(url, { method: 'DELETE' })
  const matches = JSON.stringify(received) === JSON.stringify(step.received)
  return pending ?? (matches ? null : `second computer received ${JSON.stringify(received)}`)
}
