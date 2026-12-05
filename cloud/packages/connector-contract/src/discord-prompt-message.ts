import { DISCORD_MESSAGE_MAX_LENGTH } from './discord-message-split.js'
import type { ConnectorPendingPrompt } from './event-messages.js'

// A bot's pending prompt (event-messages.ts) as a Discord message: an approval's options, or a
// question's, as buttons under what it asks; anything Discord can't show is a link to Orca.
//
// What the cloud must enforce on a click (an INTERACTION_CREATE of type MESSAGE_COMPONENT):
// - Bound to one prompt: a button's custom_id names the card's binding, an id the cloud mints for
//   this one message and keeps with the bot, the conversation, the promptId and the option ids.
//   readDiscordPromptCustomId reads it; discordPromptAnswer maps the press to that prompt's option id
//   only, and gives null for anything else.
// - Only an allowed user answers: whoever pressed it (the interaction's member or user) must be one
//   the conversation's server lets ask the bot now (its people, a role they hold now as the
//   interaction's member.roles says, in a channel its limits allow), or the bot's owner there. An
//   approval answers only for the bot's owner or the person whose request raised it.
// - Rechecked at click time: the bot still has its Discord bot and is still in that server, and the
//   machine's latest hello still allows the presser; a prompt whose limits changed since it was
//   posted is checked against the new ones.
// - Expired, answered or replayed presses are refused: a binding it doesn't know, a promptId that is
//   no longer the conversation's pending prompt (answered in Orca, superseded, its turn ended), a
//   binding already used (marked used before the answer delivery is queued, so two presses can't
//   both answer), or an interaction id already seen. A refusal is an ephemeral reply
//   (discordPromptRefusal), never an answer.
// - Never an implicit approval: an `unsupported` prompt, one raised outside the conversation
//   (raisedBy 'orca'), and any prompt this can't show (no options, too many, labels that read the
//   same once cut) become a link to Orca. A link button sends nothing back, and a press that maps to
//   no option sends nothing to the machine.

/** Discord's limits for a message's text and its buttons. */
export const DISCORD_PROMPT_LIMITS = {
  maxContentChars: DISCORD_MESSAGE_MAX_LENGTH,
  maxActionRows: 5,
  maxButtonsPerRow: 5,
  maxButtonLabelChars: 80,
  maxCustomIdChars: 100,
  maxLinkUrlChars: 512
} as const

const MAX_BUTTONS = DISCORD_PROMPT_LIMITS.maxActionRows * DISCORD_PROMPT_LIMITS.maxButtonsPerRow

// orca-prompt:<binding>:<option index>; the binding is at most 64 characters, so it always fits 100.
export const DISCORD_PROMPT_CUSTOM_ID_PREFIX = 'orca-prompt'
export const DISCORD_PROMPT_BINDING_PATTERN = /^[A-Za-z0-9_-]{16,64}$/
const CUSTOM_ID = /^orca-prompt:([A-Za-z0-9_-]{16,64}):(\d{1,2})$/

/** Discord's button styles: primary, secondary, success, danger, link. */
export const DISCORD_BUTTON_STYLE = {
  primary: 1,
  secondary: 2,
  success: 3,
  danger: 4,
  link: 5
} as const

export type DiscordPromptButton =
  | { type: 2; style: 1 | 2 | 3 | 4; label: string; custom_id: string }
  | { type: 2; style: 5; label: string; url: string }
export type DiscordActionRow = { type: 1; components: DiscordPromptButton[] }

/**
 * A message body for POST /channels/{id}/messages. `shows`: buttons (its options), reply (a free-text
 * question the owner answers by replying), or link (only Orca can answer it).
 */
export type DiscordPromptMessage = {
  content: string
  components: DiscordActionRow[]
  // Nothing an agent wrote pings anyone.
  allowed_mentions: { parse: [] }
  shows: 'buttons' | 'reply' | 'link'
}

export type DiscordPromptCard = {
  // The cloud's id for this one message, kept with the promptId it answers.
  binding: string
  // Where Orca opens the prompt's chat; null when there's none, and the text says to open Orca.
  orcaUrl: string | null
}

const DENY = /^(?:deny|reject|decline|don['’]?t|do not|no\b|cancel|stop)/i

// At most `max` UTF-16 units (which never undercounts Discord's count), never half an emoji.
function cut(text: string, max: number): string {
  if (text.length <= max) {
    return text
  }
  const code = text.charCodeAt(max - 2)
  const end = code >= 0xd800 && code <= 0xdbff ? max - 2 : max - 1
  return `${text.slice(0, end)}…`
}

const buttonLabel = (label: string, index: number): string =>
  cut(label.trim() || `Option ${index + 1}`, DISCORD_PROMPT_LIMITS.maxButtonLabelChars)

function rows(buttons: DiscordPromptButton[]): DiscordActionRow[] {
  const out: DiscordActionRow[] = []
  for (let at = 0; at < buttons.length; at += DISCORD_PROMPT_LIMITS.maxButtonsPerRow) {
    out.push({
      type: 1,
      components: buttons.slice(at, at + DISCORD_PROMPT_LIMITS.maxButtonsPerRow)
    })
  }
  return out
}

const usableUrl = (url: string | null): url is string =>
  url !== null && url.length <= DISCORD_PROMPT_LIMITS.maxLinkUrlChars && /^https:\/\//.test(url)

function message(
  lines: string[],
  buttons: DiscordPromptButton[],
  shows: DiscordPromptMessage['shows']
): DiscordPromptMessage {
  return {
    content: cut(lines.filter(Boolean).join('\n'), DISCORD_PROMPT_LIMITS.maxContentChars),
    components: rows(buttons),
    allowed_mentions: { parse: [] },
    shows
  }
}

function linkMessage(lines: string[], card: DiscordPromptCard): DiscordPromptMessage {
  const url = usableUrl(card.orcaUrl) ? card.orcaUrl : null
  const button: DiscordPromptButton[] = url
    ? [{ type: 2, style: DISCORD_BUTTON_STYLE.link, label: 'Answer in Orca', url }]
    : []
  return message(
    [...lines, url ? 'Only Orca can answer this.' : 'Open Orca to answer this.'],
    button,
    'link'
  )
}

/** What the prompt asks, as the message's text above its buttons. */
function promptLines(prompt: ConnectorPendingPrompt): string[] {
  switch (prompt.kind) {
    case 'approval':
      return [`**Approval needed: ${prompt.tool}**`, prompt.summary ?? '']
    case 'question':
      return [
        prompt.header ? `**${prompt.header}**` : '',
        prompt.question,
        ...prompt.options.flatMap((option) =>
          option.description ? [`- **${option.label.trim()}**: ${option.description}`] : []
        )
      ]
    case 'unsupported':
      return ['**Waiting for an answer in Orca**', prompt.text ?? '']
  }
}

/** The prompt as a Discord message whose buttons answer it, or a link to Orca when it can't. */
export function discordPromptMessage(
  prompt: ConnectorPendingPrompt,
  card: DiscordPromptCard
): DiscordPromptMessage {
  if (!DISCORD_PROMPT_BINDING_PATTERN.test(card.binding)) {
    throw new Error('A prompt card binding is 16 to 64 URL-safe characters.')
  }
  const lines = promptLines(prompt)
  // Raised outside this conversation (Orca, another bot): only Orca shows what it asks.
  if (prompt.kind === 'unsupported' || prompt.raisedBy === 'orca') {
    return linkMessage(prompt.kind === 'unsupported' ? lines : [lines[0] ?? ''], card)
  }
  if (prompt.options.length === 0) {
    return prompt.kind === 'question' && prompt.byReply
      ? message([...lines, 'Reply to this message to answer.'], [], 'reply')
      : linkMessage(lines, card)
  }
  const labels = prompt.options.map((option, index) => buttonLabel(option.label, index))
  const distinct = new Set(labels.map((label) => label.toLowerCase())).size === labels.length
  if (prompt.options.length > MAX_BUTTONS || !distinct) {
    return linkMessage(lines, card)
  }
  let allowed = false
  const buttons = labels.map((label, index): DiscordPromptButton => {
    const deny = prompt.kind === 'approval' && DENY.test(label)
    const first = prompt.kind === 'approval' && !deny && !allowed
    allowed ||= first
    return {
      type: 2,
      style: deny
        ? DISCORD_BUTTON_STYLE.danger
        : first
          ? DISCORD_BUTTON_STYLE.success
          : DISCORD_BUTTON_STYLE.secondary,
      label,
      custom_id: `${DISCORD_PROMPT_CUSTOM_ID_PREFIX}:${card.binding}:${index}`
    }
  })
  return message(lines, buttons, 'buttons')
}

/** A pressed button's card and option; null for any other custom_id. */
export function readDiscordPromptCustomId(
  customId: string
): { binding: string; optionIndex: number } | null {
  const [, binding, index] = CUSTOM_ID.exec(customId) ?? []
  return binding && index ? { binding, optionIndex: Number(index) } : null
}

/**
 * The answer a press gives the prompt its binding names, or null when the press names no option of it
 * (the cloud then refuses it). The prompt is the one kept with the binding, so a press never answers
 * another prompt; a link-only prompt has no option a press can name.
 */
export function discordPromptAnswer(
  prompt: ConnectorPendingPrompt,
  press: { binding: string; optionIndex: number },
  binding: string
): { promptId: string; optionId: string } | null {
  if (press.binding !== binding || prompt.kind === 'unsupported' || prompt.raisedBy === 'orca') {
    return null
  }
  const option = prompt.options[press.optionIndex]
  return option ? { promptId: prompt.promptId, optionId: option.id } : null
}

// Why a press was refused, as the ephemeral reply only its presser sees.
export const DISCORD_PROMPT_REFUSALS = [
  'not_allowed',
  'answered',
  'expired',
  'bot_gone'
] as const
export type DiscordPromptRefusal = (typeof DISCORD_PROMPT_REFUSALS)[number]

const REFUSAL_TEXT: Record<DiscordPromptRefusal, string> = {
  not_allowed: 'You can’t answer this one.',
  answered: 'This was already answered.',
  expired: 'This is no longer waiting for an answer.',
  bot_gone: 'This bot no longer answers here.'
}

/** An interaction response (CHANNEL_MESSAGE_WITH_SOURCE, ephemeral) that answers nothing. */
export function discordPromptRefusal(reason: DiscordPromptRefusal): {
  type: 4
  data: { content: string; flags: 64; allowed_mentions: { parse: [] } }
} {
  return {
    type: 4,
    data: { content: REFUSAL_TEXT[reason], flags: 64, allowed_mentions: { parse: [] } }
  }
}

/** The posted message once it no longer waits: its text with how it ended, and no buttons. */
export function discordPromptSettled(
  posted: Pick<DiscordPromptMessage, 'content'>,
  ended: string
): Pick<DiscordPromptMessage, 'content' | 'components' | 'allowed_mentions'> {
  const line = `\n_${cut(ended, 200)}_`
  return {
    content: `${cut(posted.content, DISCORD_PROMPT_LIMITS.maxContentChars - line.length)}${line}`,
    components: [],
    allowed_mentions: { parse: [] }
  }
}
