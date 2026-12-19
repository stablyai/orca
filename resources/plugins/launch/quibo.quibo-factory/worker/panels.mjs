// Hub panels (`bin/panel`): lists them and reads one for the Panels view. Argv and limits live in the runner.
import { createFetchScheduler, createPanelRunner } from './quibo-core.mjs'

// The host caps a reply at 1 MiB and a tree at 512 KiB, so large output is cut before it is sent.
const ROW_BUDGET = 200_000
const DATA_BUDGET = 100_000
const CELL_MAX = 200
// The bridge gives a request 30s, so an action is stopped before its reply would be lost.
const RUN_TIMEOUT_MS = 25_000
const AUDIT_KEY = 'panelAudit'
const AUDIT_LIMIT = 100
const AUDIT_SHOWN = 5

const clip = (value) => String(value).slice(0, CELL_MAX)
const message = (error) => clip(error instanceof Error ? error.message : error)

function takeWithin(items, budget) {
  let size = 0
  const taken = []
  for (const item of items) {
    size += JSON.stringify(item).length
    if (size > budget) {
      break
    }
    taken.push(item)
  }
  return taken
}

function boundRows({ columns, rows, truncated }, budget) {
  const clipped = rows.map((row) => ({ ...row, cells: row.cells.map(clip) }))
  const taken = takeWithin(clipped, budget)
  return { columns: columns.map(clip), rows: taken, truncated: truncated || taken.length < rows.length }
}

function boundData({ sections, truncated }) {
  const pairs = (items) =>
    items.slice(0, 50).map(({ label, value }) => ({
      label: clip(label),
      value: typeof value === 'number' ? value : clip(value)
    }))
  const bounded = sections.map((section) => ({
    ...(section.title ? { title: clip(section.title) } : {}),
    counters: pairs(section.counters),
    fields: pairs(section.fields),
    ...(section.table ? { table: boundRows(section.table, DATA_BUDGET / 4) } : {})
  }))
  const taken = takeWithin(bounded, DATA_BUDGET)
  return { sections: taken, truncated: truncated || taken.length < sections.length }
}

/** A script may offer `--rows`, `--data` or both; one that fails is reported only if neither shows. */
async function readPanel(runner, name) {
  const [rows, data] = await Promise.allSettled([runner.rows(name), runner.data(name)])
  const table = rows.status === 'fulfilled' ? boundRows(rows.value, ROW_BUDGET) : null
  const details = data.status === 'fulfilled' ? boundData(data.value) : null
  const hasRows = Boolean(table && (table.rows.length > 0 || table.columns.length > 0))
  const hasData = Boolean(details && details.sections.length > 0)
  if (!table && !details) {
    return { rows: null, data: null, error: message(rows.reason) }
  }
  return { rows: hasRows || !hasData ? table : null, data: hasData ? details : null }
}

/** A script that only offers one of `--rows` and `--data` says nothing on the other: not a failure. */
function shownFailures(failures, content) {
  const shown = Boolean(content.rows || content.data)
  return failures.filter(
    ({ verb, reason, stderr, stdout }) =>
      !shown || !['rows', 'data'].includes(verb) || stderr || stdout || reason === 'timed out'
  )
}

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {() => Promise<{config: object} | null>} session
 */
export function registerPanels(orca, session) {
  // The last failure of each panel verb, kept until that verb works again.
  const failures = new Map()
  const failuresOf = (root, name) => {
    const key = JSON.stringify([root, name])
    return failures.get(key) ?? failures.set(key, new Map()).get(key)
  }
  // Only the selected hub is ever run from, never a path the view names.
  const runner = async () => {
    const current = await session()
    return current
      ? {
          root: current.config.root,
          ...createPanelRunner(current.config, {
            timeoutsMs: { run: RUN_TIMEOUT_MS },
            onOutcome: (name, verb, failure) => {
              const known = failuresOf(current.config.root, name)
              if (failure) {
                known.set(verb, failure)
              } else {
                known.delete(verb)
              }
            }
          })
        }
      : null
  }
  const running = new Set()
  const scheduler = createFetchScheduler()
  // `--meta` runs every script, so the schedule reuses the list the view last asked for.
  let listed = { root: '', panels: [] }
  const hubFor = (panels, root) => ({
    root,
    fetch: (name, options) => panels.fetch(name, options)
  })
  const listPanels = async (panels, root) => {
    const list = await panels.list()
    listed = { root, panels: list.panels }
    return list
  }
  let writes = Promise.resolve()
  const readAudit = async () => {
    const stored = await orca.storage.get(AUDIT_KEY)
    return Array.isArray(stored) ? stored : []
  }
  const record = (entry) => {
    writes = writes
      .then(async () =>
        orca.storage.set(AUDIT_KEY, [entry, ...(await readAudit())].slice(0, AUDIT_LIMIT))
      )
      .catch(() => {})
    return writes
  }
  orca.panels.handle('panels', async () => {
    const panels = await runner()
    if (!panels) {
      return { hub: false, panels: [], problems: [] }
    }
    const list = await listPanels(panels, panels.root)
    return { hub: true, panels: list.panels, problems: list.problems.map(message) }
  })
  orca.panels.handle('panel-content', async (input) => {
    const panels = await runner()
    const name = typeof input?.name === 'string' ? input.name : ''
    if (!panels) {
      return { rows: null, data: null, error: 'No hub is selected' }
    }
    if (listed.root !== panels.root) {
      await listPanels(panels, panels.root)
    }
    // Only a request from the open view schedules anything, so a closed view costs nothing.
    scheduler.tick(hubFor(panels, panels.root), listed.panels, name)
    const content = await readPanel(panels, name)
    return {
      ...content,
      failures: shownFailures([...failuresOf(panels.root, name).values()], content),
      fetch: scheduler.status(panels.root, name)
    }
  })
  orca.panels.handle('panel-fetch', async (input) => {
    const panels = await runner()
    const name = typeof input?.name === 'string' ? input.name : ''
    if (!panels) {
      return { started: false }
    }
    return { started: scheduler.request(hubFor(panels, panels.root), name) }
  })
  orca.panels.handle('panel-audit', async () => (await readAudit()).slice(0, AUDIT_SHOWN))
  orca.panels.handle('panel-run', async (input) => {
    const text = (value) => (typeof value === 'string' ? value : '')
    const [name, action, row] = [text(input?.name), text(input?.action), text(input?.row)]
    const panels = await runner()
    if (!panels) {
      return { output: '', error: 'No hub is selected' }
    }
    const id = JSON.stringify([name, action, row])
    if (running.has(id)) {
      return { output: '', error: 'This action is already running' }
    }
    running.add(id)
    let output = ''
    let error = null
    try {
      output = clip((await panels.run(name, action, row)).trim())
    } catch (failure) {
      error = message(failure)
    } finally {
      running.delete(id)
    }
    await record({ at: Date.now(), panel: clip(name), action: clip(action), row: clip(row), error })
    return { output, error }
  })
}
