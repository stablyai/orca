// `orca bot item`: one short line per write, one row per item, and an item with its activity.
import { botItemReference } from '../../shared/bots/bot-item-references'
import type {
  BotItemReassignNotice,
  BotItemReportDestination
} from '../../shared/bots/bot-item-reassign-notice'
import { stripTerminalControl } from '../../shared/terminal/protocol/escape/terminal-control-stripping'
import { automationWaitLabel } from '../../shared/automations/automation-wait-label'
import { itemWaitEndedText } from '../../shared/automations/item-wait-copy'
import { itemWaitEnded, linkedWaitFacts } from '../../shared/automations/item-wait-events'
import { sayAutomationRunEnglish } from '../../shared/automations/automation-run-row-copy'
import { englishTranslate } from '../../shared/i18n/english-translate'
import { formatLocalTime } from '../output/local-time'
import { botItemEventAssignee } from '../../shared/bots/bot-item-schema'
import {
  botItemCommentImages,
  BOT_ITEM_STATUSES,
  isBotItemSnoozed,
  type BotItem,
  type BotItemEvent,
  type BotItemLinkView,
  type BotItemStatus
} from '../../shared/bots/bot-items'

export type BotItemWriteView = {
  item: BotItem
  eventId: string | null
  created?: boolean
  unchanged?: boolean
  advice?: { codes: string[]; tip: string }
  reassignNotice?: BotItemReassignNotice
}

export type BotItemListView = {
  botId: string
  botName: string
  items: BotItem[]
  counts: Partial<Record<BotItemStatus, number>>
  nextCursor?: string
}

export type BotItemShowView = { item: BotItem; events: BotItemEvent[]; nextCursor?: string }

const STATUS_WORDS: Record<BotItemStatus, string> = {
  planned: 'Planned',
  working: 'In progress',
  waiting: 'Waiting',
  needs_you: 'Needs you',
  done: 'Done',
  canceled: 'Canceled'
}

/** An event's stored status in the same words as the header; anything unknown as written. */
function statusWord(value: unknown): string {
  const status = BOT_ITEM_STATUSES.find((entry) => entry === value)
  return status ? STATUS_WORDS[status] : String(value ?? '')
}

/** A title on the header's one line, however it was written. */
function titleLine(item: BotItem): string {
  return item.title.replace(/\s+/g, ' ').trim()
}

function chatWords(item: BotItem): string {
  return item.chat.title ?? (item.chat.kind === 'home' ? 'Home Chat' : `chat:${item.chat.id}`)
}

function reportDestination(to: BotItemReportDestination): string {
  switch (to.kind) {
    case 'chat':
      return to.title ? `${to.title} (chat:${to.chatId})` : `chat:${to.chatId}`
    case 'parent':
      return `parent worker${to.dispatchId ? ` dispatch:${to.dispatchId}` : ''}, then the Run mailbox once the parent settles`
    case 'terminal':
      return to.handle ? `coordinator terminal ${to.handle}` : 'coordinator terminal'
    case 'peer':
      return 'paired Orca coordinator (managed on the paired host)'
    case 'unbound':
      return 'Run mailbox (reports stay here without a coordinator; questions to the Run are refused)'
    case 'unknown':
      return 'unconfirmed'
  }
}

export function formatBotItemWrite(view: BotItemWriteView): string {
  const { item } = view
  const lines = [
    [
      `item ${item.number}`,
      STATUS_WORDS[item.status],
      ...(item.madeBy && item.owner.botId !== item.madeBy.botId
        ? [`for ${item.owner.name ?? item.owner.botId}`]
        : []),
      ...(item.assignee?.kind === 'owner' ? ['assigned to owner'] : []),
      titleLine(item),
      chatWords(item),
      ...(view.unchanged ? ['nothing changed'] : [])
    ].join(' · ')
  ]
  if (view.advice) {
    lines.push(view.advice.tip)
  }
  if (view.reassignNotice) {
    const { summary, workers } = view.reassignNotice
    lines.push(summary)
    const shown = workers.slice(0, 5)
    for (const worker of shown) {
      const parts = [
        `dispatch:${worker.dispatchId} (${worker.state})`,
        worker.title,
        worker.runId && `run:${worker.runId}`,
        `report destination: ${reportDestination(worker.destination)}`
      ]
      const line = stripTerminalControl(parts.filter(Boolean).join(' · ')).replace(/\s+/g, ' ')
      lines.push(`  ${line}`)
    }
    if (workers.length > shown.length) {
      lines.push(`  ${workers.length - shown.length} more (see --json)`)
    }
  }
  return lines.join('\n')
}

/** A list row stays one line: past this many PRs, the newest and a count. */
const ROW_PRS = 5

function linkSummary(links: readonly BotItemLinkView[]): string[] {
  const workers = links.filter((link) => link.kind === 'dispatch')
  const prs: string[] = []
  let serverPr = false
  for (const link of links) {
    const pr = link.kind === 'pr' || link.kind === 'dispatch' ? link.pr : null
    if (pr?.shown) {
      prs.push(`#${pr.number}`)
    } else if (pr) {
      serverPr = true
    }
  }
  const unique = [...new Set(prs)]
  // Past the cap, the newest distinct PRs: a later link to an earlier PR counts as new.
  const shown =
    unique.length <= ROW_PRS
      ? unique
      : [...new Set(prs.toReversed())].slice(0, ROW_PRS).toReversed()
  const hidden = unique.length - shown.length
  return [
    ...(workers.length > 0 ? [`${workers.length} worker${workers.length === 1 ? '' : 's'}`] : []),
    ...shown,
    ...(hidden > 0 ? [`${hidden} more PR${hidden === 1 ? '' : 's'}`] : []),
    ...(serverPr ? ['PR not shown for server work yet'] : [])
  ]
}

function age(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000))
  if (minutes < 60) {
    return `${minutes}m`
  }
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`
}

/** What the bot reads on a snoozed item, in list and show: it carries the guidance, not the Rules. */
function snoozedWords(until: string): string {
  return `by your owner until ${until}: don't ask about it before then; comments and worker results stay hidden from them until then, and setting it to Needs you or closing it brings it back now`
}

/** When the owner's snooze ends, while it lasts. */
function snoozedUntil(item: BotItem, now: number): string | null {
  return isBotItemSnoozed(item, now) && item.snoozedUntil !== null
    ? formatLocalTime(item.snoozedUntil)
    : null
}

export function formatBotItemRow(item: BotItem, now: number): string {
  const what = [
    titleLine(item),
    ...(item.assignee?.kind === 'owner' ? ['assigned to owner'] : []),
    ...linkSummary(item.links)
  ].join(' · ')
  const until = snoozedUntil(item, now)
  const snoozed = until ? `\n    snoozed ${snoozedWords(until)}` : ''
  const question = item.question ? `\n    asks: ${item.question.text.split('\n')[0]}` : ''
  const wait = item.wait ? `\n    waits on: ${item.wait.text}` : ''
  return `${item.number}  ${STATUS_WORDS[item.status]}  ${what}  ${chatWords(item)}  ${age(item.updatedAt, now)}${snoozed}${question}${wait}`
}

export function formatBotItemList(view: BotItemListView, now: number): string {
  const rows =
    view.items.length === 0
      ? [`${view.botName} has no items here.`]
      : view.items.map((item) => formatBotItemRow(item, now))
  return [...rows, ...(view.nextCursor ? [`More: --cursor ${view.nextCursor}`] : [])].join('\n')
}

function linkLine(link: BotItemLinkView): string {
  switch (link.kind) {
    case 'dispatch': {
      const pr = link.pr?.shown
        ? ` · PR #${link.pr.number} ${link.pr.url}`
        : link.pr
          ? ' · PR not shown for server work yet'
          : ''
      const report = link.report ? `\n    report: ${link.report.subject}` : ''
      return `dispatch:${link.ref}${link.latest ? ` (now ${link.latest})` : ''} · ${link.title ?? 'worker'} · ${link.state}${link.host ? ` on ${link.host}` : ''}${pr}${report}`
    }
    case 'pr':
      return link.pr?.shown ? `pr:${link.ref} · ${link.pr.url}` : `pr:${link.ref}`
    case 'url':
    case 'file':
      return `${link.kind}:${link.ref}`
    case 'automation':
      return `automation:${link.ref} · ${link.name ?? 'automation'} · ${link.active ? 'on' : 'gone or off'}`
  }
}

/** Links `show` prints: the newest page, so a busy item's 1,000 never flood each read. */
const SHOWN_LINKS = 50

function shownLinkLines(links: readonly BotItemLinkView[]): string[] {
  const earlier = links.length - SHOWN_LINKS
  return [
    ...(earlier > 0
      ? [`  ${earlier} earlier link${earlier === 1 ? '' : 's'}; --json lists them all`]
      : []),
    ...links.slice(-SHOWN_LINKS).map((link) => `  ${linkLine(link)}`)
  ]
}

function eventLine(event: BotItemEvent): string | null {
  const who =
    event.actor.kind === 'bot'
      ? ''
      : event.actor.kind === 'owner'
        ? `${event.actor.person?.name.replace(/\s+/g, ' ').trim() || 'Owner'}: `
        : 'Orca: '
  const data = event.data
  const words = (() => {
    switch (event.kind) {
      case 'made':
        return `made "${String(data.title ?? '')}"`
      case 'edited':
        return `edited ${Object.keys(typeof data.fields === 'object' && data.fields ? data.fields : {}).join(', ')}${data.note ? ` (${String(data.note)})` : ''}`
      case 'status':
        return `${statusWord(data.from)} → ${statusWord(data.to)}${data.note ? `: ${String(data.note)}` : ''}`
      case 'commented': {
        const images = botItemCommentImages(data).map(({ path }) => path)
        return `${String(data.text ?? '')}${images.length > 0 ? `\n    images: ${images.join(', ')}` : ''}`
      }
      case 'linked': {
        const names = linkedWaitFacts(data).map((facts) => ` (${facts.name})`)
        return `linked ${Array.isArray(data.links) ? data.links.join(', ') : ''}${names.join('')}`
      }
      case 'reassigned': {
        const [from, to] = [data.from, data.to].map((v) => {
          const a = botItemEventAssignee(v)
          return a?.kind === 'owner' ? 'owner' : (a?.name ?? a?.botId ?? '')
        })
        const note = typeof data.note === 'string' && data.note.trim() ? `: ${data.note}` : ''
        return `${from ? `reassigned from ${from} to ${to}` : `reassigned to ${to}`}${note}`
      }
      case 'snoozed':
        return typeof data.until === 'number'
          ? `snoozed until ${formatLocalTime(data.until)}`
          : 'snoozed'
      case 'unsnoozed':
        return data.early ? 'back from snooze early' : 'unsnoozed'
      case 'wait_ended': {
        const ended = itemWaitEnded(data)
        return ended
          ? `${itemWaitEndedText(ended, automationWaitLabel(ended, englishTranslate, 'activity'), englishTranslate, sayAutomationRunEnglish)}${ended.chatId ? ` · chat ${ended.chatId}` : ''}`
          : null
      }
    }
  })()
  return words === null ? null : `${event.id}  ${who}${words}`
}

export function formatBotItemShow(view: BotItemShowView, now = Date.now()): string {
  const { item } = view
  const until = snoozedUntil(item, now)
  const assignee = item.assignee?.kind === 'owner' ? ' · assignee owner' : ''
  const lines = [
    `item ${item.number} · ${STATUS_WORDS[item.status]} · ${titleLine(item)} · ${chatWords(item)} · owner ${item.owner.name ?? item.owner.botId}${assignee}`,
    `Version: ${item.version}`,
    `Link as: ${botItemReference(item.title, item.number)}`,
    ...(until ? [`Snoozed ${snoozedWords(until)}.`] : []),
    ...(item.description ? [item.description] : []),
    ...(item.doneMeans ? [`Done means: ${item.doneMeans}`] : []),
    ...(item.question ? [`Asks your owner: ${item.question.text}`] : []),
    ...(item.wait ? [`Waits on: ${item.wait.text}`] : []),
    ...(item.closeNote ? [`Closed: ${item.closeNote}`] : []),
    ...shownLinkLines(item.links),
    '',
    ...view.events.flatMap((event) => {
      const line = eventLine(event)
      return line === null ? [] : [line]
    }),
    ...(view.nextCursor ? [`More: --after ${view.nextCursor}`] : [])
  ]
  return lines.join('\n')
}
