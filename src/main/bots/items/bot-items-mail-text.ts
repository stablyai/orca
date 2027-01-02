// What item mail tells the bot (Orca's voice, workflow only). The owner's and other chats' words are
// fenced, so a comment can't pose as Orca's instructions; each mail names its event for `show --after`.
import { fenceQuotedText, inlineUntrusted, quotedPath } from '#shared/quoted-text-fence'
import { agentSessionAttachmentUploadIdOfPath } from '#shared/agent-session/agent-session-attachments'
import { BOT_TEAMMATE_FALLBACK_NAME } from '#shared/bots/chats/bot-home-of'
import type { BotWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import { BOT_QUIET_MARKER } from '#shared/bot-quiet-result'
import {
  botItemEventAssignee,
  isSameBotItemActorAssignee
} from '#shared/bots/items/bot-item-schema'
import {
  botItemCommentImages,
  botItemCommentSkills,
  botItemEventId,
  type BotItemCommentImage,
  type BotItemCommentSkill,
  type BotItemStatus
} from '#shared/bots/items/bot-items'
import {
  offsetSentImagePromptMarkers,
  remapSentImagePromptMarkers
} from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { statusOf } from './bot-items-rows'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'
import {
  BOT_ITEM_WAITED_FOR_CLOSED_WHY,
  WAITERS_NAMED,
  waitersLine
} from './bot-item-waits-for-item'
import { BOT_ITEM_WAITING_CHECK_BACK_WHY } from './bot-item-waiting-check-back'
import {
  botItemEditQuotes,
  botItemEditWords,
  withinBotItemMailLimit
} from './bot-item-edit-mail-text'

const STATUS_WORDS: Record<BotItemStatus, string> = {
  planned: 'Planned',
  working: 'In progress',
  waiting: 'Waiting',
  needs_you: 'Needs you',
  done: 'Done',
  canceled: 'Canceled'
}

function itemName(item: Pick<BotItemRecord, 'number' | 'title'>): string {
  return `item ${item.number} "${inlineUntrusted(item.title)}"`
}

function isClosed(status: BotItemStatus): boolean {
  return status === 'done' || status === 'canceled'
}

function statusWords(from: BotItemStatus, to: BotItemStatus): string {
  if (to === 'done') {
    return 'marked it Done'
  }
  if (to === 'canceled') {
    return 'canceled it'
  }
  return isClosed(from) ? `reopened it as ${STATUS_WORDS[to]}` : `moved it to ${STATUS_WORDS[to]}`
}

type Change = { event: BotItemEventRecord; item: BotItemRecord }

/** The one mail a write sends the chat whose items it changed, when that chat didn't make it; null when
 *  nothing in it is worth a mail. */
export function botItemChangeMail(
  changes: readonly Change[],
  /** How the item's bot asks its owner. */
  { questions }: Pick<BotWorkChoiceTexts, 'questions'>,
  /** Whom the work is for, when they may only ask. */
  worksFor?: string
): { subject: string; body: string } | null {
  const lead =
    changes.find(({ event }) => event.actor.kind === 'owner') ??
    changes.find(
      ({ event, item }) => event.actor.kind === 'bot' && event.actor.botId !== item.ownerBotId
    ) ??
    changes.find(({ event }) => event.actor.kind === 'bot') ??
    changes[0]
  const actor = lead?.event.actor
  const who =
    actor?.kind === 'owner'
      ? actor.person
        ? inlineUntrusted(actor.person.name, 120) || BOT_TEAMMATE_FALLBACK_NAME
        : 'Your owner'
      : actor?.kind === 'bot'
        ? actor.botId === lead?.item.ownerBotId
          ? 'Your other chat'
          : (reassignedFromName(lead?.event, actor.botId) ?? 'Another agent')
        : actor?.kind === 'orca'
          ? 'Orca'
          : null
  const lines = changes.flatMap((change) => {
    const what = changeWords(change.event)
    return what ? [{ ...change, what }] : []
  })
  const first = lines[0]
  if (!who || !first) {
    return null
  }
  const items = new Map(lines.map(({ item }) => [item.uid, item]))
  const named = items.size === 1 ? itemName(first.item) : `${items.size} items`
  const changeLines = (editSideMax: number): string[] => {
    // The mail carries every comment's images in order, so each comment's [Image #N] counts past the last's.
    let imagesBefore = 0
    return lines.flatMap(({ event, item, what }) => {
      if (isWaitingCheckBack(event)) {
        const note = str(event.data.note)
        const on = note ? ` on '${inlineUntrusted(note, 400)}'` : ''
        return `- Item ${item.number} has waited 3 days${on}. Check it, then set a wait, move it, or close it. (event ${botItemEventId(event.id)})`
      }
      if (isWaitedForClosed(event)) {
        const waited = waitedForSame(lines, event)
        const waiters = waitersLine(
          Number(event.data.closed),
          waited.map((line) => line.item.number)
        )
        return waited[0].event === event
          ? `- ${str(event.data.text)} ${waiters} (event ${botItemEventId(event.id)})`
          : []
      }
      const said =
        event.kind === 'commented' ? commentWords(event, imagesBefore, questions.reaskSkipped) : ''
      imagesBefore += event.kind === 'commented' ? botItemCommentImages(event.data).length : 0
      const edit = event.kind === 'edited' ? botItemEditQuotes(event, item.number, editSideMax) : ''
      return `- ${itemName(item)}: ${what} (event ${botItemEventId(event.id)})${said}${edit}`
    })
  }
  const commentedOn = (answers: boolean) =>
    new Set(
      lines.flatMap(({ event, item }) =>
        event.kind === 'commented' && isAnswer(event) === answers ? [item.uid] : []
      )
    )
  const repliedOn = commentedOn(false)
  const answeredOn = commentedOn(true)
  // The owner's answer or other comment on a Needs you item moves it to In progress with it.
  const movedWith = (on: Set<string>, event: BotItemEventRecord, item: BotItemRecord) =>
    event.actor.kind === 'owner' &&
    on.has(item.uid) &&
    event.kind === 'status' &&
    statusOf(event.data.from) === 'needs_you' &&
    statusOf(event.data.to) === 'working'
  const movedByReply = (event: BotItemEventRecord, item: BotItemRecord) =>
    movedWith(repliedOn, event, item) || movedWith(answeredOn, event, item)
  const replied = lines.some(({ event, item }) => movedWith(repliedOn, event, item))
  const tos = lines.flatMap(({ event, item }) =>
    event.kind === 'status' && !movedByReply(event, item) ? [statusOf(event.data.to)] : []
  )
  const answered = lines.some(({ event }) => isAnswer(event))
  const reassigned = lines.find((l) => l.event.kind === 'reassigned' && !l.item.assigneeKind)
  const ownerAssigned = lines.some(({ item }) => item.assigneeKind === 'owner')
  const next = [
    reassigned
      ? `This item is now assigned to you (status: ${STATUS_WORDS[reassigned.item.status]}). Read its full context, links and activity with \`orca bot item show ${reassigned.item.number}\`, then pick it up from there.`
      : null,
    ownerAssigned
      ? 'This item is currently assigned to your owner; stay silent unless they asked you to act.'
      : null,
    answered
      ? `${who} answered your question, and the item is In progress again: carry on with that answer. ${questions.reask}`
      : null,
    worksFor
      ? `This work is still for ${inlineUntrusted(worksFor, 120)}: it can never read or change more than they may. For more, your owner asks for it in a message of their own.`
      : null,
    replied ? `${who} replied on the item, so it moved to In progress. ${questions.reask}` : null,
    tos.some(isClosed)
      ? 'If work on a closed item is still running, stop or redirect it. Any recurring automation stays on.'
      : null,
    tos.includes('waiting')
      ? "A Waiting item waits on what its note says: leave it until that happens, and don't start work on it."
      : null,
    tos.some((to) => !isClosed(to) && to !== 'waiting') ? 'Pick a moved item up from there.' : null
  ].filter((line) => line !== null)
  const subjectWhat = lines.length === 1 ? first.what : items.size === 1 ? 'updated' : 'changed'
  return {
    subject: `${who} ${subjectWhat} (${named})`,
    body: withinBotItemMailLimit((editSideMax) =>
      [
        `${who} changed ${named}:`,
        ...changeLines(editSideMax),
        '',
        ...(next.length > 0 ? [next.join(' '), ''] : []),
        `Check with \`orca bot item show <n>\` before acting: items may have changed since, and mail can repeat after a crash. If nothing needs doing, stay silent with ${BOT_QUIET_MARKER}.`
      ].join('\n')
    )
  }
}

/** The question an answer replies to (its reader may not be the chat that asked), then the comment, both
 *  fenced, then its images by number and host path: the chat shows them with this mail,
 *  and the paths stay for a mail that arrives as a pointer or to an agent without image input. */
function commentWords(event: BotItemEventRecord, imagesBefore: number, reask: string): string {
  const images = botItemCommentImages(event.data)
  const text = offsetSentImagePromptMarkers(str(event.data.text) ?? '', images.length, imagesBefore)
  const asked = str(event.data.answeredText)
  const question = asked ? `:\nThe question:\n${fenceQuotedText(asked)}` : ''
  const said = text.trim() ? `${question ? '\nThe answer' : ''}:\n${fenceQuotedText(text)}` : ''
  return `${question}${said}${skippedNote(event.data.skipped, reask)}${imagesNote(images, imagesBefore)}${skillsNote(botItemCommentSkills(event.data))}`
}

/** The questions of the answered set the owner skipped: they are closed, unanswered. */
function skippedNote(skipped: unknown, reask: string): string {
  const questions = Array.isArray(skipped)
    ? skipped.filter((question): question is string => typeof question === 'string')
    : []
  if (questions.length === 0) {
    return ''
  }
  const named = questions.map((question) => `"${quoted(inlineUntrusted(question))}"`).join(', ')
  const closed =
    questions.length === 1
      ? `this question is closed unanswered: ${named}. If it still matters, re-ask only it`
      : `these questions are closed unanswered: ${named}. If any still matter, re-ask only those`
  return `\n  [Orca: they skipped the rest of that set, so ${closed} ${reask}.]`
}

const quoted = (text: string): string => text.replaceAll('"', '\\"')

/** Skills picked in the comment, as chat sends a picked skill: by the file its agent loads. */
function skillsNote(skills: readonly BotItemCommentSkill[]): string {
  if (skills.length === 0) {
    return ''
  }
  const named = skills
    // By name alone: the comment's token is `/name` or `$name` by the bot's agent.
    .map(({ name, path }) => `${inlineUntrusted(name)} ${quotedPath(path)}`)
    .join(', ')
  const which = skills.length === 1 ? 'a skill' : `${skills.length} skills`
  return `\n  [Orca: they picked ${which} for this; load each from its file and follow it: ${named}]`
}

/** `sent`: the images go with the mail as image-refs; otherwise only their paths do. */
function imagesNote(images: readonly BotItemCommentImage[], imagesBefore = 0, sent = true): string {
  if (images.length === 0) {
    return ''
  }
  const paths = images
    .map(({ path }, index) => `[Image #${imagesBefore + index + 1}] ${quotedPath(path)}`)
    .join(', ')
  const count = images.length === 1 ? 'an image' : `${images.length} images`
  const them = images.length === 1 ? 'it' : 'them'
  const see = sent ? `, sent with this message. If you can't see ${them}, open` : `; open ${them}`
  return `\n  [Orca: they attached ${count}${see} with your image tool: ${paths}]`
}

/** Every image the owner's comments in this mail attached, oldest first. */
export function botItemMailImages(changes: readonly { event: BotItemEventRecord }[]): string[] {
  return changes.flatMap(({ event }) =>
    event.kind === 'commented' ? botItemCommentImages(event.data).map(({ path }) => path) : []
  )
}

export function botItemMailWithoutExpiredImages(
  changes: readonly Change[],
  expired: ReadonlySet<string>
): Change[] {
  return changes.map(({ event, item }) => {
    if (event.kind !== 'commented') {
      return { event, item }
    }
    const kept: BotItemCommentImage[] = []
    const positions = botItemCommentImages(event.data).map((image) => {
      const uploadId = agentSessionAttachmentUploadIdOfPath(image.path)
      if (uploadId && expired.has(uploadId)) {
        return null
      }
      kept.push(image)
      return kept.length
    })
    if (kept.length === positions.length) {
      return { event, item }
    }
    const text = remapSentImagePromptMarkers(str(event.data.text) ?? '', positions)
    return { event: { ...event, data: { ...event.data, text, images: kept } }, item }
  })
}

function changeWords(event: BotItemEventRecord): string | null {
  switch (event.kind) {
    case 'commented':
      return isWaitingCheckBack(event)
        ? 'checked back'
        : isWaitedForClosed(event)
          ? 'ended its wait for another item'
          : isAnswer(event)
            ? `answered your question ${str(event.data.answers)}`
            : 'commented'
    case 'status': {
      const note = str(event.data.note)
      const words = statusWords(statusOf(event.data.from), statusOf(event.data.to))
      return `${words}${note ? `: "${inlineUntrusted(note, 400)}"` : ''}`
    }
    case 'edited': {
      const note = str(event.data.note)
      return `${botItemEditWords(event)}${note ? `: "${inlineUntrusted(note, 400)}"` : ''}`
    }
    case 'linked':
      return 'linked to it'
    case 'reassigned': {
      const a = botItemEventAssignee(event.data.from)
      const who =
        a?.kind === 'owner' ? 'your owner' : a?.name ? inlineUntrusted(a.name, 120) : 'another bot'
      const from = !a || isSameBotItemActorAssignee(event.actor, a) ? null : who
      const note = str(event.data.note)
      return `${from ? `reassigned it to you from ${from}` : 'reassigned it to you'}${note ? `: "${inlineUntrusted(note, 400)}"` : ''}`
    }
    default:
      return null
  }
}

function reassignedFromName(e: BotItemEventRecord | undefined, botId: string) {
  const f = e?.kind === 'reassigned' ? botItemEventAssignee(e.data.from) : null
  return f?.kind === 'bot' && f.botId === botId && f.name ? inlineUntrusted(f.name, 120) : null
}

/** The request mail an item made for another bot, or another chat, carries; the item is made once
 *  it lands, under this uid. */
export function botItemRequestMail(item: {
  uid: string
  title: string
  doneMeans: string | null
}): { subject: string; body: string } {
  const doneMeans = item.doneMeans ? `\nDone means: ${inlineUntrusted(item.doneMeans, 400)}` : ''
  return {
    subject: `New item: ${inlineUntrusted(item.title)}`,
    body: `An item was added for you: "${inlineUntrusted(item.title)}".${doneMeans}\nRead it with \`orca bot item show ${item.uid}\`, then do it and keep the item current. If show says it was never made, add it yourself if it is still wanted.`
  }
}

/** The owner's comment naming the question it replies to: written while the bot asked. */
function isAnswer(event: BotItemEventRecord): boolean {
  return event.kind === 'commented' && typeof event.data.answers === 'string'
}

/** Orca's 3-day check-back on a note-only Waiting item. */
function isWaitingCheckBack(event: BotItemEventRecord): boolean {
  return (
    event.kind === 'commented' &&
    event.actor.kind === 'orca' &&
    event.actor.why === BOT_ITEM_WAITING_CHECK_BACK_WHY
  )
}

const isWaitedForClosed = (event: BotItemEventRecord): boolean =>
  event.actor.kind === 'orca' && event.actor.why === BOT_ITEM_WAITED_FOR_CLOSED_WHY

const waitedForSame = <T extends Pick<Change, 'event'>>(
  changes: readonly T[],
  { data }: BotItemEventRecord
): T[] =>
  changes.filter(({ event }) => isWaitedForClosed(event) && event.data.closed === data.closed)

/** The changes a mail's payload lists, which the bot reads too: of many that waited for one item, only
 *  those its line names. */
export const botItemMailPayloadChanges = (changes: readonly Change[]): Change[] =>
  changes.filter(
    (change) =>
      !isWaitedForClosed(change.event) ||
      waitedForSame(changes, change.event).indexOf(change) < WAITERS_NAMED
  )

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** The bot request a comment from the bot that made an item for another bot travels as, to the
 *  item's chat. */
export function botItemMakerCommentMail(
  item: Pick<BotItemRecord, 'number' | 'title'>,
  makerName: string,
  commentText: string,
  images: readonly BotItemCommentImage[] = []
): { subject: string; body: string } {
  return {
    subject: `${makerName} commented (${itemName(item)})`,
    body: `${makerName}, which added ${itemName(item)} for you, commented on it:\n${fenceQuotedText(commentText)}${imagesNote(images, 0, false)}\n\nCheck with \`orca bot item show ${item.number}\` before acting. If nothing needs doing, stay silent with ${BOT_QUIET_MARKER}.`
  }
}
