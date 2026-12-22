// The CDP smoke step where the item waiting in an org that is not selected is swapped for another
// one, so the org's count stays the same and only its marker changes.
import { control } from './quibo-cdp-smoke-fault-steps.mjs'
import { computerUrl } from './quibo-cdp-smoke-machine-steps.mjs'
import { sleep } from './quibo-cdp-smoke-ready.mjs'

const OLD_ITEM = 'Merge PR #77 into main'
const NEW_ITEM = 'Merge PR #78 into main'
// FLEET_POLL_MS in use-quibo-fleet.ts, plus time for the reads.
const POLL_WAIT_MS = 12_000 + 3_000

// All second-computer orgs: the selected one, the one whose item is swapped, and one left alone.
const SELECTED = { name: 'Globex Labs', id: 'globex-labs' }
const SWAPPED = { name: 'Side Lab', id: 'side-lab' }
const UNTOUCHED = { name: 'Field Ops', id: 'field-ops' }

const tile = ({ id }) => `document.querySelector('[data-testid="quibo-org-tile-${id}"]')`

/** Null once Needs you lists `wanted` and not `gone`, with every org's badge still at one item. */
const queueExpression = (org, wanted, gone) => `(() => {
  const textOf = (node) => (node?.innerText ?? '').replace(/\\s+/g, ' ').trim()
  if (${tile(org)}?.getAttribute('aria-current') !== 'true') return '${org.name} is not selected'
  const queue = textOf(document.querySelector('[data-testid="quibo-needs-you-view"]'))
  if (!queue.includes('${wanted}')) return 'not in Needs you: ${wanted}'
  if (queue.includes('${gone}')) return 'still in Needs you: ${gone}'
  const badges = [${[SELECTED, SWAPPED, UNTOUCHED].map(tile).join(', ')}].map(textOf).join(', ')
  return badges === 'GL 1, SL 1, FO 1' ? null : 'org badges: ' + badges
})()`

async function snapshotReads(url) {
  const calls = await (await fetch(`${url}/calls`)).json()
  const readsOf = ({ name }) => calls[`quibo.getOrgSnapshot ${name}`] ?? 0
  return { swapped: readsOf(SWAPPED), untouched: readsOf(UNTOUCHED) }
}

async function swapOtherOrgItem({ evaluate, waitUntilReady, emulateFocus, timeoutMs }) {
  const url = await computerUrl(evaluate, 'smoke-mini')
  const wrongReads = async (before, wanted) => {
    const now = await snapshotReads(url)
    const swapped = now.swapped - before.swapped
    const untouched = now.untouched - before.untouched
    return swapped === wanted && untouched === 0
      ? null
      : `${SWAPPED.name} was read ${swapped} times (expected ${wanted}) and ${UNTOUCHED.name} ${untouched} (expected 0)`
  }
  // A hidden window polls four times slower; this only tells the page it has focus.
  await emulateFocus(true)
  try {
    await evaluate(`document.querySelector('[data-testid="quibo-nav-needs-you"]').click()`)
    const notReady = await waitUntilReady(
      () => evaluate(queueExpression(SELECTED, OLD_ITEM, NEW_ITEM)),
      timeoutMs
    )
    if (notReady) {
      return `before the swap, ${notReady}`
    }
    const before = await snapshotReads(url)
    await sleep(POLL_WAIT_MS)
    const readTooSoon = await wrongReads(before, 0)
    if (readTooSoon) {
      return `with nothing changed, ${readTooSoon}`
    }

    await control(url, '/swap-needs-you')
    const notRead = await waitUntilReady(() => wrongReads(before, 1), POLL_WAIT_MS)
    if (notRead) {
      return `after the swap, ${notRead}`
    }
    await sleep(POLL_WAIT_MS)
    const readAgain = await wrongReads(before, 1)
    if (readAgain) {
      return `one poll after the swap was read, ${readAgain}`
    }

    // Needs you lists only the selected org's items, so the swapped one shows once it is selected.
    await evaluate(`${tile(SWAPPED)}.click()`)
    const notListed = await waitUntilReady(
      () => evaluate(queueExpression(SWAPPED, NEW_ITEM, OLD_ITEM)),
      POLL_WAIT_MS
    )
    return notListed && `with ${SWAPPED.name} selected, ${notListed}`
  } finally {
    await emulateFocus(false)
    // Reseeds the fake, so the next theme pass or smoke run finds the first item again.
    await fetch(url, { method: 'DELETE' })
  }
}

export const SWAP_STEP = { name: 'Swapped item in another org', run: swapOtherOrgItem }
