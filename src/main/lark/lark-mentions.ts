// Turns the tags in a bot's words (`<@ou_…>`, as on Slack) into Feishu/Lark tags for people and bots in that chat.
import { shownConnectorName } from '../../shared/connectors/connector-file-line'
import { blankMarkdown, MARKDOWN_CODE } from '../../shared/markdown/blank-markdown'
import { unwrapLocalLinks } from '../../shared/markdown/unwrap-local-links'
import { larkChatMembersWithin, type LarkChatClient, type LarkChatNames } from './lark-chat-members'
import type { LarkInboundMessageEvent } from './lark-ws-events'

const NAMES_MAX_AGE_MS = 60_000
export const NAMES_WAIT_MS = 2_000
const MAX_NOTED_MENTIONS = 20

// `<@id>` or `<@id|Name>`, or anything Lark could read as its own `<at …>`; a backslash before one makes it words.
const TAG =
  /(\\)?(?:<@((?:ou|on)_\w+|all)(?:\|([^<>]*))?>|<at\b(?:([^<>]*)>(?:([^<]*)<\/at\s*>)?)?)/gi
const AT_ID = /(?:^|[\s/])(?:user_id|ids?|email)\s*=\s*["']?([^"'\s/]+)/i
const OPEN_ID = /^ou_\w+$/
export const LARK_EVERYONE_TAG = '<at id=all></at>'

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
 */
export type LarkMentionText = { markdown: string; message: string; plain: string; file: string }

/** The chat a message goes to, or the one person a DM addressed by open_id reaches. */
export type LarkMentionPlace =
  | { chatId: string; receiveIdType?: 'chat_id' | 'open_id' }
  | { openId: string }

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

/**
 * Tags only people and bots in the place it goes to: an id from elsewhere stays words, as does a tag
 * in code, a quote or a link. Lark refuses a whole card over one id it can't find.
 * `<@all>` rings everyone only where `everyone` allows it; Lark's own `<at …all>` never does.
 */
export async function larkMentionText(
  client: LarkChatClient,
  place: LarkMentionPlace,
  written: string,
  { everyone = false }: { everyone?: boolean } = {}
): Promise<LarkMentionText> {
  // Before tags are read: a file name decoded from a link can hold one.
  const text = unwrapLocalLinks(written)
  if (text.search(TAG) === -1) {
    return { markdown: text, message: text, plain: text, file: text }
  }
  const [names, outsideCode, outsideAll, writtenOutside] = await Promise.all([
    larkNamesAt(client, place),
    blankMarkdown(text, MARKDOWN_CODE),
    blankMarkdown(text, NOT_OWN_WORDS),
    everyone ? blankMarkdown(written, NOT_OWN_WORDS) : ''
  ])
  // Unwrapping a local link must not turn its text or file name into a ring.
  const ring = /<@all\b/i.test(writtenOutside)
  const own = outsideAll.replace(HTML_CODE_OR_LINK, (html) => ' '.repeat(html.length))
  const render = (form: keyof LarkMentionText): string =>
    text.replace(
      TAG,
      (raw: string, escaped, slackId, slackLabel, attributes, label, at: number) => {
        // Sent code keeps `<@…>`, which Lark never reads, but no `<at …>`: that one could notify everyone.
        if ((slackId || form === 'file') && outsideCode[at] !== raw[0]) {
          return raw
        }
        const id: string | undefined = slackId ?? AT_ID.exec(attributes ?? '')?.[1]
        const all = slackId?.toLowerCase() === 'all'
        const name =
          (all ? 'all' : shownConnectorName(names.get(id ?? ''))) ??
          shownConnectorName(slackLabel ?? label) ??
          shownConnectorName(id)
        if (!id || !name) {
          return raw.replace('<', '<\u200b')
        }
        if (
          form === 'plain' ||
          form === 'file' ||
          escaped ||
          !(all ? ring : names.has(id)) ||
          !own.startsWith(raw, at)
        ) {
          return `@${name}`
        }
        if (all) {
          return form === 'markdown' ? LARK_EVERYONE_TAG : '<at user_id="all">all</at>'
        }
        return form === 'markdown' ? `<at id=${id}></at>` : `<at user_id="${id}">${name}</at>`
      }
    )
  return {
    markdown: render('markdown'),
    message: render('message'),
    plain: render('plain'),
    file: render('file')
  }
}

/** Orca's line on whom a message tagged, with the ids the agent tags them by. */
export function larkMentionNote(
  event: Pick<LarkInboundMessageEvent, 'mentions'>,
  botOpenId: string | undefined
): string | undefined {
  const tagged = new Map<string, string>()
  for (const { openId, name } of event.mentions) {
    const shown = shownConnectorName(name)
    if (openId && openId !== botOpenId && OPEN_ID.test(openId) && shown) {
      tagged.set(openId, `<@${openId}|${shown}>`)
    }
  }
  return tagged.size > 0
    ? `[Orca: tagged in their message: ${[...tagged.values()].slice(0, MAX_NOTED_MENTIONS).join(', ')}]`
    : undefined
}
