// `orca bot tree` as text: bot, then its chats, then each chat's workers and items, ids on every line.
import {
  BOT_TREE_FINISHED_SHOWN,
  type BotTreeBot,
  type BotTreeChat,
  type BotTreeChoice,
  type BotTreeItem,
  type BotTreePullRequest,
  type BotTreeResult,
  type BotTreeWorker
} from '../../shared/bots/bot-tree'
import { BOT_CHAT_ID_PREFIX } from '../../shared/bots/bot-chat-row'
import { oneLine } from '../workspaces/worktree-ps-format'

function choiceWords(choice: BotTreeChoice): string {
  return [choice.agent, choice.model, choice.effort].filter(Boolean).join('/')
}

function prWords(prs: readonly BotTreePullRequest[]): string {
  return prs.map((pr) => `PR #${pr.number}${pr.state ? ` ${pr.state}` : ''}`).join(', ')
}

function problemWords(problems: readonly string[]): string {
  return problems.length > 0 ? `  ! ${problems.join(', ')}` : ''
}

function facts(parts: readonly (string | null | undefined | false)[]): string {
  return parts.filter(Boolean).join('  ')
}

function workerLines(worker: BotTreeWorker, full: boolean): string[] {
  const head = facts([
    `[${worker.state}]`,
    worker.workerName && oneLine(worker.workerName),
    // A name that only repeats the Task title says it once.
    worker.workerName !== worker.title && `task ${JSON.stringify(oneLine(worker.title))}`,
    worker.dispatchId
      ? `dispatch ${worker.dispatchId}`
      : !worker.sessionId && `pane ${worker.workerId}`,
    worker.sessionId && `session ${worker.sessionId}`,
    worker.note,
    worker.startedByWorkerId && `started by worker ${worker.startedByWorkerId}`
  ])
  const place = facts([
    choiceWords(worker),
    worker.hostId ?? 'host unknown',
    worker.branch && `branch ${worker.branch}`,
    worker.workspacePath ?? (worker.worktreeId ? `worktree ${worker.worktreeId}` : null),
    worker.observedCwd.state === 'observed' && worker.observedCwd.path !== worker.workspacePath
      ? `cwd ${worker.observedCwd.path}`
      : null,
    prWords(worker.prs),
    worker.itemIds.join(', ')
  ])
  const ids = full
    ? [
        facts([
          `worker ${worker.workerId}`,
          worker.dispatchIds.length > 1 && `dispatches ${worker.dispatchIds.join(', ')}`,
          worker.runId && `run ${worker.runId}`,
          worker.taskId && `task ${worker.taskId}`,
          worker.worktreeId && `worktree ${worker.worktreeId}`,
          worker.paneKey && `pane ${worker.paneKey}`,
          `cwd ${worker.observedCwd.state === 'observed' ? worker.observedCwd.path : 'unknown'}`
        ])
      ]
    : []
  return [
    `    - ${head}${problemWords(worker.problems)}`,
    ...[
      place,
      worker.progressNote && `note ${JSON.stringify(oneLine(worker.progressNote))}`,
      ...ids
    ]
      .filter(Boolean)
      .map((line) => `        ${line}`)
  ]
}

function itemLine(item: BotTreeItem): string {
  return `    ${facts([item.id, item.status, JSON.stringify(oneLine(item.title)), prWords(item.prs)])}${problemWords(item.problems)}`
}

function chatLines(chat: BotTreeChat, bot: BotTreeBot, full: boolean): string[] {
  const kind = chat.origin === 'home' ? 'Home Chat' : `${chat.origin} chat`
  const head = facts([
    chat.state === 'missing'
      ? chat.title
      : chat.origin === 'home'
        ? kind
        : `${kind} ${JSON.stringify(oneLine(chat.title))}`,
    `[${chat.state}]`,
    chat.chatId === 'unknown'
      ? null
      : chat.chatId
        ? `${BOT_CHAT_ID_PREFIX}${chat.chatId}`
        : 'not started',
    chat.liveSessionId && `session ${chat.liveSessionId}`,
    choiceWords(chat)
  ])
  const items = bot.items.filter((item) => chat.itemIds.includes(item.id))
  return [
    `  ${head}${problemWords(chat.problems)}`,
    ...items.map(itemLine),
    ...chat.workers.flatMap((worker) => workerLines(worker, full)),
    ...(chat.finishedHidden > 0
      ? [
          `    ${chat.finishedHidden} more finished worker${chat.finishedHidden === 1 ? '' : 's'} (--full shows all, default ${BOT_TREE_FINISHED_SHOWN})`
        ]
      : [])
  ]
}

function botLines(bot: BotTreeBot, full: boolean): string[] {
  const head = facts([
    bot.name,
    bot.id,
    choiceWords(bot),
    bot.paused && 'paused',
    bot.current && '(this bot)',
    full && bot.homePath
  ])
  // Items under no listed chat, such as ones whose chat is gone.
  const listed = new Set(bot.chats.flatMap((chat) => chat.itemIds))
  const loose = bot.items.filter(
    (item) =>
      !listed.has(item.id) &&
      (full || item.problems.length > 0 || (item.status !== 'done' && item.status !== 'canceled'))
  )
  return [
    head,
    ...(bot.itemsUnavailable ? ['  ! items could not be read'] : []),
    ...bot.chats.flatMap((chat) => chatLines(chat, bot, full)),
    ...(loose.length > 0 ? ['  Items in no listed chat', ...loose.map(itemLine)] : []),
    ...(bot.chats.length === 0 && loose.length === 0 ? ['  nothing to show'] : [])
  ]
}

export function formatBotTree(tree: BotTreeResult, options: { full: boolean }): string {
  if (tree.bots.length === 0) {
    return `Nothing to show on ${tree.hostName}.`
  }
  return tree.bots.map((bot) => botLines(bot, options.full).join('\n')).join('\n\n')
}
