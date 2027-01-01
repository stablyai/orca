// `orca bot item`: one short line per write, one row per item, and an item with its activity.
import { botItemReference } from '../../shared/bots/items/bot-item-references'
import { automationWaitLabel } from '../../shared/automations/automation-wait-label'
import { itemWaitEndedText } from '../../shared/automations/item-wait-copy'
import { itemWaitEnded, linkedWaitFacts } from '../../shared/automations/item-wait-events'
import {
  botItemWaitConsiderPlanned,
  botItemWaitStructuredLine,
  botItemWaitWakeLine
} from '#shared/bots/items/bot-item-wait-wake'
import { sayAutomationRunEnglish } from '../../shared/automations/automation-run-row-copy'
import { englishTranslate } from '../../shared/i18n/english-translate'
import { formatLocalTime } from '../output/local-time'
import { quotedBotItemQuestion } from '#shared/bots/items/bot-item-question-view'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { botItemEventAssignee } from '../../shared/bots/items/bot-item-schema'
import {
  botItemCommentImages,
  BOT_ITEM_STATUSES,
  isBotItemSnoozed,
  type BotItem,
  type BotItemEvent,
  type BotItemLinkView,
  type BotItemStatus
} from '../../shared/bots/items/bot-items'

type BotItemWriteView = RpcResultByMethod['bots.items.set']

type BotItemListView = RpcResultByMethod['bots.items.list']

type BotItemShowView = RpcResultByMethod['bots.items.show']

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

export function formatBotItemWrite(view: BotItemWriteView): string {
  const { item } = view
  const lines = [
    [
      `item ${item.number}`,
      STATUS_WORDS[item.status],
      ...(view.otherBotOwner || (item.madeBy && item.owner.botId !== item.madeBy.botId)
        ? [`for ${item.owner.name ?? item.owner.botId}`]
        : []),
      ...(item.assignee?.kind === 'owner' ? ['assigned to owner'] : []),
      titleLine(item),
      chatWords(item),
      ...(view.unchanged ? ['nothing changed'] : [])
    ].join(' · ')
  ]
  const wait = item.wait
  if (item.status === 'waiting' && wait) {
    const structured = botItemWaitStructuredLine(wait, englishTranslate)
    if (structured) {
      lines.push(structured)
    }
    const wake = botItemWaitWakeLine(item, englishTranslate)
    if (wake) {
      lines.push(wake)
    }
    const planned = botItemWaitConsiderPlanned(item, englishTranslate)
    if (planned) {
      lines.push(planned)
    }
  }
  if (view.advice) {
    lines.push(view.advice.tip)
  }
  if (view.slackQuestion) {
    lines.push(view.slackQuestion)
  }
  if (view.intro) {
    lines.push(view.intro)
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

/** The first question; `text` opens with the context when the ask has one. */
function askLine({ text, decisions = [] }: NonNullable<BotItem['question']>): string {
  const first = decisions[0]?.question ?? text
  return `${decisions.length > 1 ? '1. ' : ''}${first.split('\n')[0]}`
}

export function formatBotItemRow(item: BotItem, now: number): string {
  const what = [
    titleLine(item),
    ...(item.assignee?.kind === 'owner' ? ['assigned to owner'] : []),
    ...linkSummary(item.links)
  ].join(' · ')
  const until = snoozedUntil(item, now)
  const snoozed = until ? `\n    snoozed ${snoozedWords(until)}` : ''
  const question = item.question ? `\n    asks: ${askLine(item.question)}` : ''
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

export function formatBotItemShow(view: BotItemShowView, now = Date.now(), isHere = true): string {
  const { item } = view
  const until = snoozedUntil(item, now)
  const assignee = item.assignee?.kind === 'owner' ? ' · assignee owner' : ''
  const lines = [
    `item ${item.number} · ${STATUS_WORDS[item.status]} · ${titleLine(item)} · ${chatWords(item)} · owner ${item.owner.name ?? item.owner.botId}${assignee}`,
    `Version: ${item.version}`,
    ...(isHere ? [`Link as: ${botItemReference(item.title, item.number)}`] : []),
    ...(until ? [`Snoozed ${snoozedWords(until)}.`] : []),
    ...(item.description ? [item.description] : []),
    ...(item.doneMeans ? [`Done means: ${item.doneMeans}`] : []),
    ...(view.openAsk?.questions ?? []).map(
      (question) =>
        `Asks your owner (still open from ${view.openAsk?.eventId}): ${quotedBotItemQuestion(question) || 'see there'}`
    ),
    ...(item.question ? [`Asks your owner: ${item.question.text}`] : []),
    ...(item.wait ? [`Waits on: ${item.wait.text}`] : []),
    ...(item.wait
      ? [
          botItemWaitStructuredLine(item.wait, englishTranslate),
          botItemWaitWakeLine(item, englishTranslate),
          botItemWaitConsiderPlanned(item, englishTranslate)
        ].filter((line): line is string => line !== null)
      : []),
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
