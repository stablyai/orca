// The Notion-backed org for the CDP smoke (--notion): synthetic data for the fake computer to serve,
// and the steps that check it. Nothing here calls Notion or holds a token.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { buildBoardSteps } from './quibo-cdp-smoke-notion-board.mjs'
import { HOME_VIEW, THIS_COMPUTER_STEP } from './quibo-cdp-smoke-machine-steps.mjs'

// The host sync's own mapping. Core is a CommonJS TypeScript package, so plain Node needs its tsx.
// Loaded on first use: tsx does not load under Bun, which runs the smoke's unit tests.
const corePackage = fileURLToPath(new URL('../../src/packages/quibo/package.json', import.meta.url))
let notionSync
const columnForNotionTask = (task) => {
  notionSync ??= createRequire(corePackage)('tsx/cjs/api').require(
    './src/tickets/notion-sync.ts',
    corePackage
  )
  return notionSync.columnForNotionTask(task)
}

const DATA_SOURCE = 'Smoke Sprint Board'
const PAGE_SIZE = 3
const POLL_MS = 100

// The app shows Notion tasks only for an org whose name contains "learning heroes". The rest is made up.
export const NOTION_ORG = { id: 'learning-heroes-smoke', name: 'Learning Heroes Smoke' }

const TASKS = [
  ['Draft the smoke newsletter', 'Not started', 'todo', 'High', 'Ada Sample', 5],
  ['Record the demo voiceover', 'In progress', 'in_progress', 'Medium', 'Ben Sample', 15],
  ['Check the landing page copy', 'In review', 'in_progress', 'Low', 'Ada Sample', 40],
  ['Plan the smoke webinar', 'Not started', 'todo', null, 'Ben Sample', 70],
  ['Send the smoke survey', 'Done', 'done', null, 'Ada Sample', 200]
]
const bodyOf = (title) => `Synthetic Notion page for “${title}”.`

const listTasks = (now = Date.now()) =>
  TASKS.map(([title, status, bucket, priority, assignee, minutesAgo], index) => ({
    id: `smoke-notion-${index + 1}`,
    title,
    url: `https://notion.invalid/smoke-notion-${index + 1}`,
    status,
    bucket,
    assignees: [assignee],
    priority,
    lastEditedTime: new Date(now - minutesAgo * 60_000).toISOString()
  }))

const listBoardTickets = () =>
  listTasks().map((task, index) => ({
    id: `NT-${index + 1}`,
    source: 'notion',
    externalId: task.id,
    url: task.url,
    title: task.title,
    column: columnForNotionTask(task),
    assignees: task.assignees,
    priority: task.priority,
    updatedAt: task.lastEditedTime
  }))

export const NOTION_SNAPSHOT = { notionConnected: true, notionDataSourceName: DATA_SOURCE }

export const NOTION_METHODS = {
  'notion.status': () => ({
    connected: true,
    workspace: { botId: 'smoke-bot', botName: null, workspaceName: 'Smoke Workspace' }
  }),
  'notion.listBoardTickets': listBoardTickets,
  'notion.syncBoardTickets': () => ({
    ok: true,
    tickets: listBoardTickets(),
    added: 0,
    updated: TASKS.length
  }),
  'notion.listTasks': (_state, { query = '', cursor }) => {
    const tasks = listTasks().filter((t) => t.title.toLowerCase().includes(query.toLowerCase()))
    const end = Number(cursor ?? 0) + PAGE_SIZE
    return {
      ok: true,
      dataSourceName: DATA_SOURCE,
      tasks: tasks.slice(end - PAGE_SIZE, end),
      nextCursor: end < tasks.length ? String(end) : null
    }
  },
  'notion.getTask': (_state, { pageId }) => {
    const task = listTasks().find((t) => t.id === pageId)
    return task
      ? { ok: true, task, markdown: bodyOf(task.title), truncated: false, readOnly: true }
      : { ok: false, error: 'Unknown smoke task' }
  }
}

const TASKS_VIEW = '[data-testid="quibo-tasks-view"]'
const NOTION_TASK = TASKS[0][0]
const BOARD = {
  Queued: ['Draft the smoke newsletter', 'Plan the smoke webinar'],
  Spec: [],
  'In progress': ['Record the demo voiceover'],
  Review: ['Check the landing page copy'],
  Done: ['Send the smoke survey']
}

export const NOTION_STEPS = [
  {
    name: 'Notion computer',
    kind: 'machine',
    label: 'smoke-mini',
    // Its loopback address is a tunnel on this computer, so it is not shown as the other one's.
    subtitle: 'connected via network',
    view: HOME_VIEW,
    // Notion's five tasks and the engine's four tickets, like the Tasks screen.
    lines: ['9 total', 'Sources: Notion, Quibo Engine', 'Not started\n3', 'Done\n2', '7 open']
  },
  {
    name: 'Tasks Notion task',
    kind: 'task',
    id: 'tasks',
    view: TASKS_VIEW,
    item: NOTION_TASK,
    texts: [...TASKS.map(([title]) => title), `Open in ${DATA_SOURCE}`, bodyOf(NOTION_TASK)],
    launch: false
  },
  {
    name: 'Tasks engine ticket',
    kind: 'task',
    id: 'tasks',
    view: TASKS_VIEW,
    item: 'T-203 · Trim the nightly report',
    texts: ['Synthetic smoke ticket 203.'],
    launch: true
  },
  ...buildBoardSteps({
    tasksView: TASKS_VIEW,
    layoutColumns: TASKS.map(([title, status]) => [title, status]),
    columns: BOARD,
    listed: TASKS.slice(0, PAGE_SIZE).map(([title]) => title),
    item: NOTION_TASK,
    itemBody: bodyOf(NOTION_TASK)
  }),
  THIS_COMPUTER_STEP
]

/** Opens Tasks and selects the row for `step.item`. */
export function buildSelectTaskExpression(step) {
  return `(async () => {
    document.querySelector('[data-testid="quibo-nav-tasks"]').click()
    const until = Date.now() + 10_000
    for (;;) {
      const row = [...document.querySelectorAll(${JSON.stringify(`${step.view} button[aria-selected] span`)})]
        .find((node) => node.textContent.trim() === ${JSON.stringify(step.item)})
      if (row) {
        row.closest('button').click()
        return true
      }
      if (Date.now() > until) return false
      await new Promise((resolve) => setTimeout(resolve, ${POLL_MS}))
    }
  })()`
}

/** Evaluates to null when the drawer has a Launch button exactly when the step expects one. */
export function buildLaunchPendingExpression(step) {
  return `(() => {
    const drawer = document.querySelector('[data-testid="quibo-ticket-drawer"]')
    const title = drawer?.querySelector('h2')?.textContent
    if (!title || !${JSON.stringify(step.item)}.endsWith(title)) return 'ticket drawer not open'
    const shown = [...drawer.querySelectorAll('button')].some((node) => node.textContent.trim() === 'Launch')
    if (shown === ${step.launch}) return null
    return shown ? 'Launch button shown for a Notion task' : 'no Launch button for an engine ticket'
  })()`
}
