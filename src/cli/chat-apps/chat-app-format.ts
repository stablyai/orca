// Shared output formatting for per-app chat CLI commands (`orca slack`, `orca lark`, ...).
import type { LarkMentionsResult } from '#shared/connectors/lark-mention-result'
import type { CoreChatVerb } from '#shared/connectors/chat-app-registry'
import { inlineUntrusted, untrustedContent } from '#shared/quoted-text-fence'
import { formatFileSize } from '#shared/text/format-bytes'

export type RefView = { ref: string; label: string }
type MessageFile = { id: string; name: string; type?: string; size?: number }

export type ActionResult = {
  target?: RefView
  notices?: string[]
  queued?: true
  url?: string
  note?: string
  /** A staged file waits on this machine, by this name, until the person accepts it. */
  offered?: string
  messages?: (RefView & {
    author: string
    app?: true
    text: string
    at: number
    url?: string
    files?: MessageFile[]
  })[]
  download?: MessageFile & { data?: string; url?: string; ticket?: string; filePath?: string }
  upload?: { url: string }
  before?: string
  matches?: (RefView & { text?: string })[]
  mentions?: LarkMentionsResult
  access?: {
    member: boolean
    canRead: boolean
    canPost: boolean
    howToJoin?: string
    joined?: true
  }
}

export const refViewLine = (view: RefView) => `${view.ref}  ${view.label}`
const authorName = (name: string) => inlineUntrusted(name, 64) || 'someone'

type FindLine = (view: RefView) => string

const orNothing = (line: string | undefined): string[] => (line ? [line] : [])
const targetLine = ({ target }: ActionResult) => (target ? [refViewLine(target)] : [])
const yesNo = (value: boolean) => (value ? 'yes' : 'no')

function formatMatches(result: ActionResult, findLine: FindLine): string {
  const matches = result.matches?.length
    ? result.matches.map((match) =>
        match.text === undefined
          ? findLine(match)
          : `${findLine(match)}\n${untrustedContent('what it says', match.text)}`
      )
    : ['No matches.']
  return [...matches, ...orNothing(result.note)].join('\n')
}

function fileLine(file: MessageFile): string {
  const facts = [
    authorName(file.name),
    ...orNothing(file.type),
    ...(file.size === undefined ? [] : [formatFileSize(file.size)])
  ]
  return `[Orca: file ${file.id}: ${facts.join(', ')}; --download ${file.id} saves it]`
}

function formatMessage(message: NonNullable<ActionResult['messages']>[number]): string {
  const author = authorName(message.author)
  const who = message.app ? `the app ${author} posted` : `${author} wrote`
  return [
    message.url ? `${message.ref}  ${message.url}` : message.ref,
    untrustedContent(`${who}, ${new Date(message.at).toISOString()}`, message.text),
    ...(message.files ?? []).map(fileLine)
  ].join('\n')
}

function formatMessages(result: ActionResult): string {
  const messages = (result.messages ?? []).map(formatMessage)
  return [
    ...targetLine(result),
    ...(messages.length > 0 ? messages : ['No messages.']),
    ...(result.before ? [`Older: --before ${result.before}`] : []),
    ...orNothing(result.note)
  ].join('\n')
}

function formatAccess(result: ActionResult): string {
  const { access } = result
  if (!access) {
    return targetLine(result).join('\n')
  }
  const { joined, member, canRead, canPost } = access
  return [
    ...targetLine(result),
    `${joined ? 'Joined. ' : ''}In it: ${yesNo(member)}; can read: ${yesNo(canRead)}; can post: ${yesNo(canPost)}`,
    ...orNothing(access.howToJoin)
  ].join('\n')
}

function formatPosted(result: ActionResult): string {
  if (!result.target) {
    return 'Posted.'
  }
  return [
    `${result.queued ? 'Queued' : 'Posted'}: ${refViewLine(result.target)}`,
    ...(result.url ? [`Link: ${result.url}`] : []),
    ...orNothing(result.note),
    ...formatMentionsLine(result.mentions),
    ...(result.notices ?? [])
  ].join('\n')
}

/** Shared human-readable formatting for core chat verbs. */
export function formatCoreActionResult(
  verb: CoreChatVerb,
  result: ActionResult,
  options?: { formatFindLine?: FindLine }
): string {
  switch (verb) {
    case 'find':
      return formatMatches(result, options?.formatFindLine ?? refViewLine)
    case 'read':
      return formatMessages(result)
    case 'check':
      return formatAccess(result)
    case 'post':
    case 'attach':
      return formatPosted(result)
    case 'react':
      return result.target ? refViewLine(result.target) : 'Done.'
    case 'edit':
      return result.target ? `Edited: ${result.target.ref}` : 'Edited.'
    case 'delete':
      return result.target ? `Deleted: ${result.target.ref}` : 'Deleted.'
  }
}

export const formatSaved = (file: MessageFile, savedTo: string) =>
  `Saved ${authorName(file.name)} to ${savedTo}`

function formatMentionsLine(mentions: LarkMentionsResult | undefined): string[] {
  if (!mentions || (mentions.rendered.count === 0 && mentions.degraded.count === 0)) {
    return []
  }
  const parts = [`${mentions.rendered.count} rendered`]
  if (mentions.degraded.count > 0) {
    const details = mentions.degraded.reasons
      .map(
        ({ id, reason }) =>
          `${id}: ${reason === 'not_in_chat' ? 'not in this chat' : 'member list unavailable'}`
      )
      .join(', ')
    parts.push(`${mentions.degraded.count} degraded (${details})`)
  }
  return [`Mentions: ${parts.join('; ')}.`]
}
