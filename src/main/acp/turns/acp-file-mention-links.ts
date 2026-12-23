import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { nativeChatTextAttachmentParts } from '../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { splitAtProseUrlTerminators } from '../../../shared/text/prose-url-boundary'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionPrependedContext } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import type { ContentBlock } from '../generated/acp-protocol.generated'

/** The person's own text, without the context Orca prepended ahead of it. */
export function ownMentionTexts(
  blocks: AgentJournalMessageItem['blocks'],
  prependedContext: AgentSessionPrependedContext | undefined
): string[] {
  const leading = prependedContext && 'blocks' in prependedContext ? prependedContext.blocks : 0
  const merged =
    prependedContext && 'textChars' in prependedContext ? prependedContext.textChars : 0
  return blocks
    .slice(leading)
    .flatMap((block, index) =>
      block.type === 'text'
        ? [index === 0 && merged > 0 ? block.text.slice(merged) : block.text]
        : []
    )
}

// The lookbehind tries each run only from its start; without it a long run costs quadratic time.
const TRAILING_PUNCTUATION = /(?<![.,;:!?)\]}`"'*])[.,;:!?)\]}`"'*]+$/
const MAX_PROSE_SCAN_CHARS = 1024
const MAX_PROSE_CUTS = 16

/** The real path of a file inside `realRoot`, null if it exists but cannot be linked; symlinks and `..` cannot leave it. */
async function fileInside(
  realRoot: string,
  path: string,
  maxBytes: number
): Promise<string | null | undefined> {
  const target = await realpath(resolve(realRoot, path)).catch(() => undefined)
  if (!target) {
    return undefined
  }
  // Byte-exact: Unicode or case folding would admit a sibling folder on Linux.
  const inside = relative(realRoot, target)
  if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    return null
  }
  return (await stat(target).then(
    (info) => info.isFile() && info.size <= maxBytes,
    () => false
  ))
    ? target
    : null
}

/** One link per `@path` naming a file inside `root`; larger files stay text for the agent's own tools. */
export async function acpFileMentionLinks(
  texts: readonly string[],
  root: string,
  maxBytes: number
): Promise<ContentBlock[]> {
  const mentions = new Map<string, string>()
  for (const text of texts) {
    for (const { path, text: token } of nativeChatTextAttachmentParts(text, true, () => true)) {
      if (path) {
        mentions.set(token, path)
      }
    }
  }
  const realRoot = mentions.size > 0 ? await realpath(root).catch(() => null) : null
  if (!realRoot) {
    return []
  }
  const links = new Map<string, ContentBlock>()
  for (const [token, path] of mentions) {
    // Punctuation after a mention belongs to the sentence unless the name itself exists.
    const trimmed = path.replace(TRAILING_PUNCTUATION, '')
    const candidates = new Set([path, trimmed])
    if (token === `@${path}`) {
      // Each mark is its own piece: a name may end inside a run, as in `報告（草稿）。`.
      const pieces = splitAtProseUrlTerminators(trimmed.slice(0, MAX_PROSE_SCAN_CHARS)).flatMap(
        (piece, index) => (index % 2 === 1 ? [...piece] : [piece])
      )
      // Longest first, so a shorter file never wins over a longer name that exists.
      for (let end = Math.min(pieces.length - 1, MAX_PROSE_CUTS); end > 0; end--) {
        const cut = pieces.slice(0, end).join('')
        candidates.add(cut).add(cut.replace(TRAILING_PUNCTUATION, ''))
      }
    }
    for (const name of candidates) {
      const target = await fileInside(realRoot, name, maxBytes)
      if (target && !links.has(target)) {
        links.set(target, { type: 'resource_link', uri: pathToFileURL(target).href, name })
      }
      if (target !== undefined) {
        break
      }
    }
  }
  return [...links.values()]
}
