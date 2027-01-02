// Turns the tags in a bot's words (`<@ou_…>`, as on Slack) into Feishu/Lark tags for people and bots in that chat.
import type {
  LarkMentionDegradeReason,
  LarkMentionsResult
} from '#shared/connectors/lark-mention-result'
import { shownConnectorName } from '../../shared/connectors/connector-file-line'
import { blankMarkdown, MARKDOWN_CODE } from '../../shared/markdown/blank-markdown'
import { unwrapLocalLinks } from '../../shared/markdown/unwrap-local-links'
import {
  larkChatMembersForMentions,
  larkChatMembersWithin,
  larkChatMembersWithinState,
  type LarkChatClient,
  type LarkChatMembersLookupOptions,
  type LarkChatMembersState,
  type LarkChatNames
} from './lark-chat-members'
import type { LarkInboundMessageEvent } from './lark-ws-events'

const NAMES_MAX_AGE_MS = 60_000
export const NAMES_WAIT_MS = 2_000
const MAX_NOTED_MENTIONS = 20

// `<@id>` or `<@id|Name>`, or anything Lark could read as its own `<at …>`; a backslash before one makes it words.
const TAG =
  /(\\)?(?:<@((?:ou|on)_\w+|all)(?:\|([^<>]*))?>|<at\b(?:([^<>]*)>(?:([^<]*)<\/at\s*>)?)?)/gi
const AT_ID = /(?:^|[\s/])(?:user_id|ids?|email)\s*=\s*["']?([^"'\s/]+)/i
const OPEN_ID = /^ou_\w+$/

const NOT_OWN_WORDS = [
  ...MARKDOWN_CODE,
  'blockquote',
  'link',
  'linkReference',
  'image',
  'imageReference'
] as const
// Lark shows a tag in these HTML elements as a real one.
const HTML_CODE_OR_LINK = /<(code|pre|a|link)\b[^<>]*>[^]*?(?:<\/\1\s*>|$)/gi

/**
 * `markdown` for a card and `message` for a text message, with real tags; `plain` reads each as `@Name`.
 * `file` is `plain` with code as written, only for an attached file: Lark would read a tag anywhere else.
 * `mentions` says which tags rendered and which stayed plain text, and why.
 */
export type LarkMentionText = {
  markdown: string
  message: string
  plain: string
  file: string
  mentions: LarkMentionsResult
}

type LarkMentionForm = Exclude<keyof LarkMentionText, 'mentions'>

/** The chat a message goes to, or the one person a DM addressed by open_id reaches. */
export type LarkMentionPlace =
  | { chatId: string; receiveIdType?: 'chat_id' | 'open_id' }
  | { openId: string }

type LarkMentionTextOptions = {
  /** Wait for a complete member list, retrying failed or timed-out loads; for outbound posts. */
  strictMembers?: boolean
  memberLookup?: LarkChatMembersLookupOptions
}

/** Who can be tagged there: only those read so far when Lark takes too long, so an answer never waits on it. */
export async function larkNamesAt(
  client: LarkChatClient,
  place: LarkMentionPlace,
  waitMs = NAMES_WAIT_MS
): Promise<LarkChatNames> {
  if ('openId' in place || place.receiveIdType === 'open_id') {
    return new Map([['openId' in place ? place.openId : place.chatId, '']])
  }
  return larkChatMembersWithin(client, place.chatId, waitMs, NAMES_MAX_AGE_MS)
}

function larkNamesLookupAt(
  client: LarkChatClient,
  place: LarkMentionPlace,
  options: LarkMentionTextOptions
): Promise<LarkChatMembersState> {
  if ('openId' in place || place.receiveIdType === 'open_id') {
    return Promise.resolve({
      names: new Map([['openId' in place ? place.openId : place.chatId, '']]),
      complete: true
    })
  }
  if (options.strictMembers) {
    return larkChatMembersForMentions(client, place.chatId, {
      maxAgeMs: NAMES_MAX_AGE_MS,
      ...options.memberLookup
    })
  }
  return larkChatMembersWithinState(client, place.chatId, NAMES_WAIT_MS, NAMES_MAX_AGE_MS)
}

const emptyMentions = (): LarkMentionsResult => ({
  rendered: { count: 0, ids: [] },
  degraded: { count: 0, ids: [], reasons: [] }
})

/**
 * Tags only people and bots in the place it goes to: an id from elsewhere and everyone (`all`) stay
 * words, as does a tag in code, a quote or a link. Lark refuses a whole card over one id it can't find.
 */
export async function larkMentionText(
  client: LarkChatClient,
  place: LarkMentionPlace,
  written: string,
  options: LarkMentionTextOptions = {}
): Promise<LarkMentionText> {
  // Before tags are read: a file name decoded from a link can hold one.
  const text = unwrapLocalLinks(written)
  if (text.search(TAG) === -1) {
    return { markdown: text, message: text, plain: text, file: text, mentions: emptyMentions() }
  }
  const [lookup, outsideCode, outsideAll] = await Promise.all([
    larkNamesLookupAt(client, place, options),
    blankMarkdown(text, MARKDOWN_CODE),
    blankMarkdown(text, NOT_OWN_WORDS)
  ])
  const { names, complete } = lookup
  const own = outsideAll.replace(HTML_CODE_OR_LINK, (html) => ' '.repeat(html.length))
  const mentions = emptyMentions()
  const render = (form: LarkMentionForm): string =>
    text.replace(
      TAG,
      (raw: string, escaped, slackId, slackLabel, attributes, label, at: number) => {
        // Sent code keeps `<@…>`, which Lark never reads, but no `<at …>`: that one could notify everyone.
        if ((slackId || form === 'file') && outsideCode[at] !== raw[0]) {
          return raw
        }
        const id: string | undefined = slackId ?? AT_ID.exec(attributes ?? '')?.[1]
        const name =
          shownConnectorName(names.get(id ?? '')) ??
          shownConnectorName(slackLabel ?? label) ??
          shownConnectorName(id)
        if (!id || !name) {
          return raw.replace('<', '<\u200b')
        }
        const native =
          form !== 'plain' &&
          form !== 'file' &&
          !escaped &&
          names.has(id) &&
          own.startsWith(raw, at)
        if (
          form === 'markdown' &&
          !escaped &&
          own.startsWith(raw, at) &&
          id.toLowerCase() !== 'all'
        ) {
          if (names.has(id)) {
            mentions.rendered.ids.push(id)
          } else {
            const reason: LarkMentionDegradeReason = complete
              ? 'not_in_chat'
              : 'members_unavailable'
            mentions.degraded.ids.push(id)
            mentions.degraded.reasons.push({ id, reason })
          }
        }
        if (!native) {
          return `@${name}`
        }
        return form === 'markdown' ? `<at id=${id}></at>` : `<at user_id="${id}">${name}</at>`
      }
    )
  const markdown = render('markdown')
  const message = render('message')
  const plain = render('plain')
  const file = render('file')
  mentions.rendered.count = mentions.rendered.ids.length
  mentions.degraded.count = mentions.degraded.ids.length
  return { markdown, message, plain, file, mentions }
}

/** Orca's line on whom a message tagged, with the ids the agent tags them by. */
export function larkMentionNote(
  event: Pick<LarkInboundMessageEvent, 'mentions' | 'chatType' | 'senderType'>,
  botOpenId: string | undefined
): string | undefined {
  const tagged = new Map<string, string>()
  let taggedSelf = false
  for (const { openId, name } of event.mentions) {
    const shown = shownConnectorName(name)
    if (openId && openId === botOpenId) {
      taggedSelf = true
    } else if (openId && OPEN_ID.test(openId) && shown) {
      tagged.set(openId, `<@${openId}|${shown}>`)
    }
  }
  if (!tagged.size) {
    return undefined
  }
  // People get a separate mention note. For an app, include the bot in the recipient list only.
  const self =
    taggedSelf && event.chatType === 'group' && event.senderType !== 'user' ? 'you, ' : ''
  const recipients = [...tagged.values()].slice(0, MAX_NOTED_MENTIONS).join(', ')
  return `[Orca: tagged in their message: ${self}${recipients}]`
}
