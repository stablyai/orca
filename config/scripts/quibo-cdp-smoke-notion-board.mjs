// The CDP smoke steps (--notion) for the task boards: Layout B's own, then the legacy shell's Notion
// board, for which they turn that shell on, focus the fake computer there, and put both back at the end.
const COMPUTER_ID = 'smoke-mini'
const LEGACY_SHELL_KEY = 'quibo.legacyShell'

const PAGE = `
  const button = (label, root = document) =>
    [...root.querySelectorAll('button')].find((node) => node.textContent.trim() === label)
  const columns = () => Object.fromEntries(
    [...document.querySelectorAll('section')]
      .filter((node) => node.querySelector(':scope > header') && node.querySelector(':scope > ul'))
      .map((node) => [
        node.querySelector('header span').textContent.trim(),
        [...node.querySelectorAll('li > span:first-child')].map((title) => title.textContent.trim())
      ]))
  const cardFor = (title) => [...document.querySelectorAll('section > ul > li')]
    .find((node) => node.firstElementChild.textContent.trim() === title)
`

const inPage = (body) => `(() => { ${PAGE} ${body} })()`

const focusComputer = (id) =>
  `window.__store.getState().setActiveRuntimeEnvironmentPreference(${JSON.stringify(id)})`

/** Shows Layout B's board, checks each card's column, opens one in the drawer and goes back to the list. */
async function toggleTasksBoard({ evaluate, waitUntilReady, timeoutMs }, tasksView, wanted, item) {
  const inView = (body) =>
    evaluate(
      inPage(`
        const view = document.querySelector(${JSON.stringify(tasksView)})
        if (!view) return 'Tasks is not open'
        const cards = [...view.querySelectorAll('[data-testid="quibo-tasks-board"] li button')]
        const titleOf = (card) => card.firstElementChild.textContent.trim()
        ${body}
      `)
    )
  const press = (label) =>
    inView(`
      const toggle = button('${label}', view)
      toggle?.click()
      return toggle ? null : 'no ${label} button'
    `)
  const settle = (body) => waitUntilReady(() => inView(body), timeoutMs)
  return (
    (await press('Board')) ??
    (await settle(`
      for (const [title, column] of ${JSON.stringify(wanted)}) {
        const card = cards.find((found) => titleOf(found) === title)
        const shown = card?.closest('section').getAttribute('aria-label') ?? 'no column'
        if (shown !== column) return title + ' is in ' + shown + ', not in ' + column
      }
      return null
    `)) ??
    (await inView(`
      cards.find((found) => titleOf(found) === ${JSON.stringify(item)}).click()
      return null
    `)) ??
    (await settle(`
      const open = document.querySelector('[data-testid="quibo-ticket-drawer"] h2')?.textContent
      return open === ${JSON.stringify(item)} ? null : 'the card did not open in the drawer'
    `)) ??
    (await press('List')) ??
    (await settle(`return cards.length ? 'board still on screen' : null`))
  )
}

/** Reloads into the legacy shell (`legacy`) or Layout B, and waits until it is up. */
async function switchShell({ evaluate, reload, waitUntilReady, timeoutMs }, legacy) {
  await evaluate(`{
    window.__smokeOldPage = true
    ${legacy ? `localStorage.setItem('${LEGACY_SHELL_KEY}', '1')` : `localStorage.removeItem('${LEGACY_SHELL_KEY}')`}
  }`)
  await reload()
  return waitUntilReady(
    () =>
      evaluate(`(() => {
        const state = window.__store?.getState()
        if (window.__smokeOldPage || !state?.settings || !state.runtimeEnvironments?.length) {
          return 'app not back after a reload'
        }
        const shell = document.querySelector('[data-quibo-shell]')
          ? 'Layout B'
          : document.querySelector('[data-workspace-shell-content]') ? 'legacy' : 'no'
        return shell === '${legacy ? 'legacy' : 'Layout B'}' ? null : shell + ' shell on screen'
      })()`),
    timeoutMs
  )
}

async function openBoard(page, wanted) {
  const { evaluate, waitUntilReady, timeoutMs } = page
  if ((await evaluate(focusComputer(COMPUTER_ID))) !== true) {
    return 'could not focus the Notion computer'
  }
  const blocked = await switchShell(page, true)
  if (blocked) {
    return blocked
  }
  await evaluate(`window.__store.getState().openTaskPage({ taskSource: 'notion' })`)
  const noToggle = await waitUntilReady(
    () =>
      evaluate(
        inPage(`
          const board = button('Board')
          if (!board) return 'Board button not found'
          board.click()
          return null
        `)
      ),
    timeoutMs
  )
  if (noToggle) {
    return noToggle
  }
  return waitUntilReady(async () => {
    const shown = JSON.stringify(await evaluate(inPage('return columns()')))
    return shown === JSON.stringify(wanted) ? null : `board shows ${shown}`
  }, timeoutMs)
}

/** `body` is the synthetic page text, which only a preview shows. */
async function openCardPreview({ evaluate, waitUntilReady, timeoutMs }, title, body) {
  const clicked = await evaluate(
    inPage(`
      const card = cardFor(${JSON.stringify(title)})
      if (!card) return false
      ;(card.querySelector('button, a, [role="button"]') ?? card).click()
      return true
    `)
  )
  if (!clicked) {
    return `no card for “${title}”`
  }
  return waitUntilReady(
    () =>
      evaluate(
        `document.body.innerText.includes(${JSON.stringify(body)}) ? null : 'no preview after clicking the card'`
      ),
    Math.min(timeoutMs, 3_000)
  )
}

async function backToList(page, titles) {
  const { evaluate, waitUntilReady, timeoutMs } = page
  let listFailure
  try {
    await evaluate(inPage(`button('List')?.click()`))
    listFailure = await waitUntilReady(
      () =>
        evaluate(
          inPage(`
            if (Object.keys(columns()).length) return 'board still on screen'
            const rows = [...document.querySelectorAll('button[aria-selected] span')]
              .map((node) => node.textContent.trim())
            const missing = ${JSON.stringify(titles)}.find((title) => !rows.includes(title))
            return missing ? 'not in the list: ' + missing : null
          `)
        ),
      timeoutMs
    )
  } catch (error) {
    listFailure = error.message
  }
  // Even after a failure: later steps and theme passes need Layout B and this computer.
  const unfocused = (await evaluate(focusComputer(null))) === true
  const shellFailure = await switchShell(page, false)
  return listFailure ?? shellFailure ?? (unfocused ? null : 'could not focus this computer again')
}

/** `columns` maps every legacy board column to its titles, `layoutColumns` those of Layout B, `listed` is the list's first page. */
export function buildBoardSteps({ tasksView, layoutColumns, columns, listed, item, itemBody }) {
  return [
    {
      // Runs right after a step that leaves Tasks open.
      name: 'Tasks board toggle',
      run: (page) => toggleTasksBoard(page, tasksView, layoutColumns, item)
    },
    { name: 'Notion board', run: (page) => openBoard(page, columns) },
    {
      name: 'Notion board preview',
      expectedFailure: 'board cards are not clickable, so a task cannot be opened from the board',
      run: (page) => openCardPreview(page, item, itemBody)
    },
    { name: 'Notion board back to list', run: (page) => backToList(page, listed) }
  ]
}
