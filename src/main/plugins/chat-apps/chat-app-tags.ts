import { shownConnectorName } from '#shared/connectors/connector-file-line'
import { PLUGIN_TAG, pluginTagId } from '#shared/connectors/plugin-chat-tags'
import type { ChatIncoming, ChatTag } from '#shared/plugins/workers/plugin-chat-protocol'

type Person = ChatIncoming['sender']
/** The name of somebody who was seen in the chat, maybe empty; undefined for anybody else. */
export type NameOf = (person: string) => string | undefined

// While Orca works on an answer, a tag stands between signs that no text may have:
// a sign, the id, NAME, the name, END. READ: as the agent wrote it. RINGS: checked, for the app.
const [READ, RINGS, NAME, END] = ['\uFDD0', '\uFDD1', '\uFDD2', '\uFDD3']
const SIGNS = /[\uFDD0-\uFDD3]/g
const READ_TAG = /\uFDD0([^\uFDD2]*)\uFDD2([^\uFDD3]*)\uFDD3/g
const RINGING_TAG = /\uFDD1([^\uFDD2]*)\uFDD2([^\uFDD3]*)\uFDD3/g
const MOST_IN_NOTE = 20

const agentTag = (id: string, name: string): string => `<@person:${pluginTagId(id)}|${name}>`

function decoded(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return ''
  }
}

/** First of all, so that no text brings its own. */
export const withoutSigns = (text: string): string => text.replace(SIGNS, '')

/** Before Markdown is read: a tag has nothing in it then that Markdown knows. */
export const markTags = (markdown: string): string =>
  markdown.replace(
    PLUGIN_TAG,
    (_tag, _body, id: string, name = '') => `${READ}${id}${NAME}${pluginTagId(name)}${END}`
  )

/** Code and addresses have it as the agent wrote it. */
export const unmarkTags = (text: string): string =>
  text.replace(READ_TAG, (_tag, id: string, name: string) =>
    name ? `<@person:${id}|${decoded(name)}>` : `<@person:${id}>`
  )

/** In plain words: those that ring somebody of the chat, and of the others the name. */
export const checkTags = (text: string, nameOf: NameOf | undefined): string =>
  text.replace(READ_TAG, (_tag, written: string, label: string) => {
    const id = decoded(written)
    const known = id ? nameOf?.(id) : undefined
    const name = shownConnectorName(known) ?? shownConnectorName(decoded(label)) ?? 'someone'
    return known === undefined
      ? `@\u200b${name}`
      : // A long answer is never cut inside a name.
        `${RINGS}${pluginTagId(id)}${NAME}@${name.replaceAll(' ', '\u00a0')}${END}`
  })

export const quietTags = (text: string): string =>
  text.replace(RINGING_TAG, (_tag, _id, name: string) => name.replace('@', '@\u200b'))

/** As people see it. */
export const seenText = (marked: string): string => marked.replace(RINGING_TAG, '$2')

/** The start of a marked text of which people see at most `length`; no tag is parted. */
export function startWithTags(marked: string, length: number): string {
  let hidden = 0
  for (const { 0: tag, 2: name = '', index } of marked.matchAll(RINGING_TAG)) {
    if (index - hidden + name.length > length) {
      return marked.slice(0, Math.min(index, length + hidden))
    }
    hidden += tag.length - name.length
  }
  return marked.slice(0, length + hidden)
}

/** One at the very start, for which there is no room. */
export const quietFirstTag = (marked: string): string =>
  marked.startsWith(RINGS) ? marked.replace(new RegExp(RINGING_TAG.source), quietTags) : marked

/** A post for the app: the text, and beside it where its tags are. The app may have lost that since. */
export function takeTags(marked: string, canTag = false): { text: string; tags?: ChatTag[] } {
  if (!canTag) {
    return { text: withoutSigns(quietTags(marked)) }
  }
  const tags: ChatTag[] = []
  let text = ''
  let end = 0
  for (const { 0: tag, 1: id = '', 2: name = '', index } of marked.matchAll(RINGING_TAG)) {
    text += marked.slice(end, index)
    const shown = name.replaceAll('\u00a0', ' ')
    tags.push({ offset: text.length, length: shown.length, person: decoded(id) })
    text += shown
    end = index + tag.length
  }
  text += marked.slice(end)
  return { text: withoutSigns(text), ...(tags.length > 0 ? { tags } : {}) }
}

/** What people wrote, with nothing in it that looks like a tag of the agent. */
export const withoutAgentTags = (text: string): string => text.replace(/<@(?=person:)/g, '<@\u200b')

/** The words of a message with its tags as the agent writes them. `met`: hears of everybody in one. */
export function readTags(
  { text, tags = [] }: Pick<ChatIncoming, 'text' | 'tags'>,
  me: string,
  nameOf: NameOf,
  met: (person: Person) => void
): string {
  let read = ''
  let end = 0
  for (const { offset, length, person } of tags.toSorted((a, b) => a.offset - b.offset)) {
    const written = text.slice(offset, offset + length)
    const name = shownConnectorName(nameOf(person)) ?? shownConnectorName(written)
    if (person !== me && offset >= end && written.length === length && name) {
      met({ id: person, name })
      read += withoutAgentTags(text.slice(end, offset)) + agentTag(person, name)
      end = offset + length
    }
  }
  return read + withoutAgentTags(text.slice(end))
}

/** Orca's line on how to tag those who wrote what the agent reads. */
export function tagNote(
  people: readonly (Partial<Person> | undefined)[],
  nameOf: NameOf
): string | null {
  const tags = new Set(
    people.slice(0, MOST_IN_NOTE).flatMap((person) => {
      const name = person?.id && shownConnectorName(nameOf(person.id))
      return person?.id && name ? [agentTag(person.id, name)] : []
    })
  )
  return tags.size > 0
    ? `[Orca: writing a tag notifies that person; use one only when they need to see it, and in a table with \\| for its |: ${[...tags].join(', ')}]`
    : null
}
