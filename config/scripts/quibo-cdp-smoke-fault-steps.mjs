// The CDP smoke steps where the second fake computer is slow to report its health, then goes away.
import {
  ALL_MACHINES_STEP,
  BELL,
  buildOpenNeedsYouExpression,
  COMPUTER_SWITCHER,
  computerUrl
} from './quibo-cdp-smoke-machine-steps.mjs'

const REMOTE_ITEM = 'Merge PR #77 into main'
const LOCAL_ITEM = 'Merge PR #42 into main'
const CHECKING_WATCH_MS = 3_000
// The app only reports a lost link after its own reconnect attempts, about 20 s in.
const LINK_CHANGE_TIMEOUT_MS = 60_000
/** What the app logs for a computer it cannot reach; an error only when nothing was dropped. */
const UNREACHABLE = /Could not connect to the remote (Orca|Quibo) runtime/

// Page-side helpers shared by the expressions below.
const PAGE = `
  const textOf = (node) => (node?.innerText ?? '').replace(/\\s+/g, ' ').trim()
  const card = (id) => textOf(document.querySelector('[data-testid="machine-health-card-' + id + '"]'))
  const dots = () => ['[data-testid="machine-health-card-smoke-mini"]', '[data-testid="quibo-agent-computers"] li:nth-child(2)']
    .map((root) => document.querySelector(root + ' .size-2.rounded-full'))
    .map((dot) => dot ? getComputedStyle(dot).backgroundColor : 'none').join(' / ')
  const badge = () => textOf(document.querySelector('${BELL}')).replace(/\\D+/g, '')
  const shows = (text) => document.body.innerText.includes(text)
  // Either the second computer's own seeded reading, or no reading at all.
  const isOwnReading = (text) =>
    !/%|GB|slots: \\d/.test(text) ||
    ['CPU 37%', '12 / 32 GB', 'Worker slots: 1 / 3 in use'].every((part) => text.includes(part))
  const borrowed = () => {
    const mini = card('smoke-mini')
    if (mini && (!mini.startsWith('Machine health · smoke mini') || !isOwnReading(mini))) {
      return 'its card shows: ' + mini
    }
    // The Agents computer list holds both computers in one box; its rows are read below.
    const chips = [...document.querySelectorAll('main span')].filter((node) =>
      textOf(node) === 'smoke mini' && !node.closest('[data-testid="quibo-agent-computers"]'))
    const rows = chips.map((node) => textOf(node.closest('[class*="rounded-lg"], [class*="rounded-[10px]"]')))
    const machines = [...document.querySelectorAll('[data-testid="quibo-agent-computers"] li')]
      .map(textOf).filter((text) => text.startsWith('smoke mini'))
    const wrong = [...rows, ...machines].find((text) => /T-10\\d|Acme Robotics/.test(text))
    return wrong ? 'listed under its name: ' + wrong : null
  }
`

const inPage = (body) => `(() => { ${PAGE} ${body} })()`

/** Checks every render, not samples: the states these steps look for can last under 100 ms. */
function watchExpression(name, check) {
  return inPage(`
    window.__smokeWatch?.observer.disconnect()
    const seen = {}
    const look = () => { ${check} }
    const observer = new MutationObserver(look)
    observer.observe(document.body, { subtree: true, childList: true, characterData: true })
    window.__smokeWatch = { name: ${JSON.stringify(name)}, seen, observer }
    look()
    return true
  `)
}

const watched = (key) => `window.__smokeWatch?.seen[${JSON.stringify(key)}] ?? null`

export async function control(url, path) {
  const response = await fetch(url + path, { method: 'POST' })
  if (!response.ok) {
    throw new Error(`second computer refused ${path}: HTTP ${response.status}`)
  }
}

async function reloadIntoAllMachines({ evaluate, waitUntilReady, reload, timeoutMs }) {
  await evaluate('window.__smokeOldPage = true')
  await reload()
  const blocked = await waitUntilReady(
    () =>
      evaluate(`!window.__smokeOldPage && document.querySelector('[data-testid="quibo-computer-switcher"]') &&
        window.__store?.getState().runtimeEnvironments?.length ? null : 'shell not back after a reload'`),
    timeoutMs
  )
  if (blocked) {
    return blocked
  }
  // Nobody picked a computer since the reload, so this is where the app starts.
  const start = `· ${ALL_MACHINES_STEP.subtitle}`
  return waitUntilReady(
    () =>
      evaluate(
        `document.querySelector(${JSON.stringify(COMPUTER_SWITCHER)})?.textContent.endsWith(${JSON.stringify(start)})
          ? null : 'the app did not start on All Machines'`
      ),
    timeoutMs
  )
}

const selectOrg = ({ evaluate, waitUntilReady, timeoutMs }, id) =>
  waitUntilReady(
    () =>
      evaluate(`(() => {
        const tile = document.querySelector('[data-testid="quibo-org-tile-${id}"]')
        tile?.click()
        return tile ? null : 'no organisation tile: ${id}'
      })()`),
    timeoutMs
  )

async function slowSecondMachine({ evaluate, waitUntilReady, reload, timeoutMs }) {
  const url = await computerUrl(evaluate, 'smoke-mini')
  await control(url, '/hold-health')
  try {
    // Checking only shows before the first health reply, so the page has to start over.
    const blocked = await reloadIntoAllMachines({ evaluate, waitUntilReady, reload, timeoutMs })
    if (blocked) {
      return blocked
    }
    const notChecking = await waitUntilReady(async () => {
      const { heldHealth } = await (await fetch(url)).json()
      if (!heldHealth) {
        return 'no health request reached the second computer'
      }
      return evaluate(
        inPage(`
          if (!card('smoke-mini').endsWith('Checking…')) return 'second card: ' + card('smoke-mini')
          if (!card('local').endsWith('Engine online')) return 'first card: ' + card('local')
          return shows(${JSON.stringify(LOCAL_ITEM)}) ? null : 'first computer’s item not listed'
        `)
      )
    }, timeoutMs)
    if (notChecking) {
      return notChecking
    }
    await evaluate(
      watchExpression(
        'slow',
        `
        const mini = card('smoke-mini')
        const local = card('local')
        if (!mini.endsWith('Checking…') || /%|GB|slots: \\d/.test(mini)) seen.wrong ??= 'second card: ' + mini
        if (!local.startsWith('Machine health · smoke mac') || !local.endsWith('Engine online')) {
          seen.wrong ??= 'first card: ' + local
        }
        if (!shows(${JSON.stringify(LOCAL_ITEM)})) seen.wrong ??= 'first computer’s item left the list'
      `
      )
    )
    await new Promise((resolve) => setTimeout(resolve, CHECKING_WATCH_MS))
    const wrong = await evaluate(watched('wrong'))
    await evaluate('window.__smokeWatch.observer.disconnect()')
    if (wrong) {
      return `while its health was held, ${wrong}`
    }
  } finally {
    await control(url, '/release-health')
  }
  return waitUntilReady(
    () =>
      evaluate(
        inPage(`
          const mini = card('smoke-mini')
          return mini.includes('CPU 37%') && mini.endsWith('Engine online')
            ? null : 'after the health reply, second card: ' + mini
        `)
      ),
    timeoutMs
  )
}

const goTo = (section) => `document.querySelector('[data-testid="quibo-nav-${section}"]').click()`

async function dropSecondMachine({ evaluate, waitUntilReady, reload, timeoutMs }) {
  const url = await computerUrl(evaluate, 'smoke-mini')
  // Why: the approve step removed this approval at once; a hidden window polls slowly, so reload for the reseeded one.
  const blocked = await reloadIntoAllMachines({ evaluate, waitUntilReady, reload, timeoutMs })
  if (blocked) {
    return blocked
  }
  await evaluate(goTo('home'))
  const noOrg = await selectOrg({ evaluate, waitUntilReady, timeoutMs }, 'globex-labs')
  if (noOrg) {
    return noOrg
  }
  const notReady = await waitUntilReady(
    () =>
      evaluate(
        inPage(`
          if (!card('smoke-mini').endsWith('Engine online')) return 'second card: ' + card('smoke-mini')
          return shows(${JSON.stringify(REMOTE_ITEM)}) ? null : 'its approval is not listed before the drop'
        `)
      ),
    timeoutMs
  )
  if (notReady) {
    return notReady
  }
  await evaluate(
    watchExpression(
      'drop',
      `
      const mini = card('smoke-mini')
      if (mini && !mini.endsWith('Engine online') && shows(${JSON.stringify(REMOTE_ITEM)})) {
        seen.lingered ??= 'its approval was still listed when its card read: ' + mini
      }
      seen.borrowed ??= borrowed() ?? undefined
      if (mini.endsWith('Checking…')) seen.checking ??= mini
      if (mini.endsWith('Reconnecting…')) {
        seen.reconnecting ??= dots()
        if (seen.offline) seen.flapped ??= mini
      }
      if (mini.endsWith('Offline')) seen.offline ??= dots()
    `
    )
  )
  await control(url, '/drop')
  const stillThere = await waitUntilReady(
    () =>
      evaluate(
        inPage(`
          const mini = card('smoke-mini')
          if (!mini || mini.endsWith('Engine online')) return 'second card: ' + (mini || 'not on screen')
          if (/%|GB|slots: \\d/.test(mini)) return 'second card keeps readings: ' + mini
          if (shows(${JSON.stringify(REMOTE_ITEM)})) return 'its approval is still on Home'
          if (shows('All clear')) return 'Home says all clear for an organisation it cannot read'
          return shows('Could not reach smoke mini') ? null : 'Home does not say it cannot reach it'
        `)
      ),
    Math.max(timeoutMs, LINK_CHANGE_TIMEOUT_MS)
  )
  if (stillThere) {
    return stillThere
  }
  const noFirstOrg = await selectOrg({ evaluate, waitUntilReady, timeoutMs }, 'acme-robotics')
  if (noFirstOrg) {
    return noFirstOrg
  }
  const firstChanged = await waitUntilReady(
    () =>
      evaluate(
        inPage(`
          if (!shows(${JSON.stringify(LOCAL_ITEM)})) return 'first computer’s item left the list'
          if (!card('local').endsWith('Engine online')) return 'first card: ' + card('local')
          if (badge() !== '2') return 'bell count: ' + badge()
          const org = [...document.querySelectorAll('[data-testid^="quibo-org-tile-"]')]
            .map(textOf).find((text) => /^GL \\d/.test(text))
          return org ? 'its organisation keeps a badge: ' + org : null
        `)
      ),
    timeoutMs
  )
  if (firstChanged) {
    return firstChanged
  }
  await evaluate(buildOpenNeedsYouExpression())
  const inQueue = await waitUntilReady(
    () =>
      evaluate(
        inPage(`
          const queue = textOf(document.querySelector('[data-testid="quibo-needs-you-view"]'))
          if (!queue.includes(${JSON.stringify(LOCAL_ITEM)})) return 'first computer’s item not in Needs you'
          return /#77|smoke mini/.test(queue) ? 'its approval is still in Needs you' : null
        `)
      ),
    timeoutMs
  )
  await evaluate(goTo('home'))
  const wrong = await evaluate(watched('borrowed'))
  return inQueue ?? (wrong ? `this computer’s data under its name: ${wrong}` : null)
}

const AMBER = 'rgb(245, 158, 11)'
const GRAY = 'rgb(113, 113, 122)'

async function droppedCardTurnsOffline({ evaluate, waitUntilReady, timeoutMs }) {
  const pending = await waitUntilReady(
    () =>
      evaluate(
        inPage(
          `return card('smoke-mini').endsWith(' Offline') ? null : 'second card: ' + card('smoke-mini')`
        )
      ),
    Math.max(timeoutMs, LINK_CHANGE_TIMEOUT_MS)
  )
  if (pending) {
    return pending
  }
  const seen = await evaluate('window.__smokeWatch.seen')
  if (seen.checking || seen.flapped) {
    return `the card went back to: ${seen.checking ?? seen.flapped}`
  }
  if (seen.reconnecting !== `${AMBER} / ${AMBER}`) {
    return `card / Agents computer list dots while reconnecting: ${seen.reconnecting ?? 'never reconnecting'}`
  }
  return seen.offline === `${GRAY} / ${GRAY}`
    ? null
    : `card / Agents computer list dots offline: ${seen.offline}`
}

async function secondMachineReturns({ evaluate, waitUntilReady, timeoutMs }) {
  await evaluate('window.__smokeWatch?.observer.disconnect()')
  await control(await computerUrl(evaluate, 'smoke-mini'), '/restore')
  await evaluate(goTo('home'))
  const noOrg = await selectOrg({ evaluate, waitUntilReady, timeoutMs }, 'globex-labs')
  if (noOrg) {
    return noOrg
  }
  return waitUntilReady(
    () =>
      evaluate(
        inPage(`
          if (!card('smoke-mini').endsWith('Engine online')) return 'second card: ' + card('smoke-mini')
          return shows(${JSON.stringify(REMOTE_ITEM)}) ? null : 'its approval did not come back'
        `)
      ),
    Math.max(timeoutMs, LINK_CHANGE_TIMEOUT_MS)
  )
}

export const SLOW_STEP = { name: 'Slow second machine', run: slowSecondMachine }

export const DROP_STEPS = [
  { name: 'Dropped second machine', run: dropSecondMachine, ignoreErrors: UNREACHABLE },
  {
    name: 'Dropped items leave at once',
    ignoreErrors: UNREACHABLE,
    run: async ({ evaluate }) =>
      (await evaluate(`window.__smokeWatch?.name`)) === 'drop'
        ? evaluate(watched('lingered'))
        : 'the drop was not watched'
  },
  {
    name: 'Dropped card reads Reconnecting, then Offline',
    ignoreErrors: UNREACHABLE,
    run: droppedCardTurnsOffline
  },
  { name: 'Second machine returns', run: secondMachineReturns, ignoreErrors: UNREACHABLE }
]
