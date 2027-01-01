// Shared output formatting for per-app chat CLI commands (`orca slack`, `orca lark`, ...).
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

/** Shared human-readable formatting for core chat verbs. */
export function formatCoreActionResult(
  verb: CoreChatVerb,
  result: ActionResult,
  options?: { formatFindLine?: (view: RefView) => string }
): string {
  const findLine = options?.formatFindLine ?? refViewLine
  switch (verb) {
    case 'find':
      return [
        ...(result.matches?.length
          ? result.matches.map((match) =>
              match.text === undefined
                ? findLine(match)
                : [findLine(match), untrustedContent('what it says', match.text)].join('\n')
            )
          : ['No matches.']),
        ...(result.note ? [result.note] : [])
      ].join('\n')
    case 'read': {
      const messages = (result.messages ?? []).map((message) =>
        [
          message.url ? `${message.ref}  ${message.url}` : message.ref,
          untrustedContent(
            `${message.app ? `the app ${authorName(message.author)} posted` : `${authorName(message.author)} wrote`}, ${new Date(message.at).toISOString()}`,
            message.text
          ),
          ...(message.files ?? []).map(
            (file) =>
              `[Orca: file ${file.id}: ${authorName(file.name)}${file.type ? `, ${file.type}` : ''}${file.size === undefined ? '' : `, ${formatFileSize(file.size)}`}; --download ${file.id} saves it]`
          )
        ].join('\n')
      )
      return [
        ...(result.target ? [refViewLine(result.target)] : []),
        ...(messages.length > 0 ? messages : ['No messages.']),
        ...(result.before ? [`Older: --before ${result.before}`] : []),
        ...(result.note ? [result.note] : [])
      ].join('\n')
    }
    case 'check': {
      const access = result.access
      return [
        ...(result.target ? [refViewLine(result.target)] : []),
        ...(access
          ? [
              `${access.joined ? 'Joined. ' : ''}In it: ${access.member ? 'yes' : 'no'}; can read: ${access.canRead ? 'yes' : 'no'}; can post: ${access.canPost ? 'yes' : 'no'}`,
              ...(access.howToJoin ? [access.howToJoin] : [])
            ]
          : [])
      ].join('\n')
    }
    case 'post':
    case 'attach':
      if (!result.target) {
        return 'Posted.'
      }
      return [
        `${result.queued ? 'Queued' : 'Posted'}: ${refViewLine(result.target)}`,
        ...(result.url ? [`Link: ${result.url}`] : []),
        ...(result.note ? [result.note] : []),
        ...(result.notices ?? [])
      ].join('\n')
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
