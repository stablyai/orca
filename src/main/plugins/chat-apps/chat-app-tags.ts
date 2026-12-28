import { shownConnectorName } from '#shared/connectors/connector-file-line'
import { pluginTagId } from '#shared/connectors/plugin-chat-accounts'
import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'

type Person = ChatIncoming['sender']
/** The name of somebody who was seen in the chat, maybe empty; undefined for anybody else. */
export type NameOf = (person: string) => string | undefined

/** How the agent writes a person: `<@person:id>` or `<@person:id|Name>`, as on Slack; `\|` in a table. */
const AGENT_TAG = /<@person:([^<>|\\\s]+)(?:\\?\|([^<>\n]*))?>/
/** Splitting a text by it puts the tags at the odd places. */
export const TAG_IN_TEXT = /(\\?<@person:[^<>|\\\s]+(?:\\?\|[^<>\n]*)?>)/
/** How the plugin writes them, both ways. */
const PLUGIN_TAG = /\[@([^[\]\n]*)\]\(person:([^()\s]+)\)/g

const MOST_IN_NOTE = 20

const agentTag = (id: string, name: string): string => `<@person:${pluginTagId(id)}|${name}>`

function readTagId(written: string): string | null {
  try {
    return decodeURIComponent(written)
  } catch {
    return null
  }
}

export const withoutTagLabels = (markdown: string, nameOf: NameOf): string =>
  markdown.replace(new RegExp(AGENT_TAG, 'g'), (tag, written: string) =>
    nameOf(readTagId(written) ?? '') === undefined ? tag : `<@person:${written}>`
  )

/** A tag that rings somebody of this chat, else only the name. */
export function writeTag(
  tag: string,
  { mentions, nameOf, quiet }: { mentions?: boolean; nameOf: NameOf; quiet?: true }
): { text: string; rings: boolean } {
  const [, written = '', label] = AGENT_TAG.exec(tag) ?? []
  const id = readTagId(written)
  const known = id === null ? undefined : nameOf(id)
  const name = shownConnectorName(known) ?? shownConnectorName(label) ?? 'someone'
  return id !== null && known !== undefined && mentions && !quiet && !tag.startsWith('\\')
    ? // A long answer is never cut inside a name.
      { text: `[@${name.replaceAll(' ', '\u00a0')}](person:${pluginTagId(id)})`, rings: true }
    : { text: `@${name}`, rings: false }
}

/** A message with its tags as the agent writes them. `met`: hears of those not seen there before.
 *  Whoever is known keeps that name, whatever a tag calls them. */
export function readTags(
  message: ChatIncoming,
  me: string,
  nameOf: NameOf,
  met: (person: Person) => void
): ChatIncoming {
  const read = (text: string): string =>
    text.replace(PLUGIN_TAG, (tag, label: string, written: string) => {
      const id = readTagId(written)
      const known = id ? nameOf(id) : undefined
      const name = shownConnectorName(known) ?? shownConnectorName(label)
      if (!id || !name || id === me) {
        return name ? `@${name}` : tag
      }
      if (!known) {
        met({ id, name })
      }
      return agentTag(id, name)
    })
  const { replyTo, threadStart } = message
  return {
    ...message,
    text: read(message.text),
    ...(replyTo?.text ? { replyTo: { ...replyTo, text: read(replyTo.text) } } : {}),
    ...(threadStart?.text ? { threadStart: { ...threadStart, text: read(threadStart.text) } } : {})
  }
}

/** Orca's line on how to tag those who wrote what the agent reads. */
export function tagNote(people: readonly (Person | undefined)[], nameOf: NameOf): string | null {
  const tags = new Set(
    people.slice(0, MOST_IN_NOTE).flatMap((person) => {
      const name = person && shownConnectorName(nameOf(person.id))
      return name ? [agentTag(person.id, name)] : []
    })
  )
  return tags.size > 0
    ? `[Orca: writing a tag notifies that person; use one only when they need to see it, and in a table with \\| for its |: ${[...tags].join(', ')}]`
    : null
}
