import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { nativeChatTextAttachmentParts } from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import { NATIVE_CHAT_QUOTED_FILE_REFERENCE } from '#shared/native-chat/input/composer/agent-image-paste'
import { splitAtProseUrlTerminators } from '#shared/text/prose-url-boundary'
import type { ContentBlock } from '../generated/acp-protocol.generated'

// The lookbehind tries each run only from its start; without it a long run costs quadratic time.
const TRAILING_PUNCTUATION = /(?<![.,;:!?)\]}`"'*])[.,;:!?)\]}`"'*]+$/
const MAX_PROSE_SCAN_CHARS = 1024
const MAX_PROSE_CUTS = 16
const LIST_SEPARATOR = /[,;\u3001\uFF0C\uFF1B\uFF64]/u
const NEXT_FILE_MENTION = new RegExp(`${LIST_SEPARATOR.source}@`, 'u')
const QUOTED_FILE = new RegExp(NATIVE_CHAT_QUOTED_FILE_REFERENCE, 'gu')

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
    // Give a quoted name its own token before a preceding bare name consumes it up to the first space.
    const spaced = text.replace(QUOTED_FILE, (token, at: number) =>
      at > 0 && LIST_SEPARATOR.test(text[at - 1]) ? ` ${token}` : token
    )
    for (const { path, text: token } of nativeChatTextAttachmentParts(spaced, true, () => true)) {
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
  const link = async (path: string, bare: boolean): Promise<number> => {
    // Punctuation after a mention belongs to the sentence unless the name itself exists.
    const trimmed = path.replace(TRAILING_PUNCTUATION, '')
    const candidates = new Set([path, trimmed])
    if (bare) {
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
        return name.length
      }
    }
    return 0
  }
  for (const [token, path] of mentions) {
    const bare = token === `@${path}`
    const matched = await link(path, bare)
    // A real name containing ",@" wins. Only look for another mention past the matched name.
    if (!bare || matched === path.length || !path.includes('@')) {
      continue
    }
    const names = path.slice(matched).split(NEXT_FILE_MENTION)
    if (names.length === 1) {
      continue
    }
    if (matched) {
      names.shift()
    }
    for (const name of new Set(names)) {
      if (name) {
        await link(name, true)
      }
    }
  }
  return [...links.values()]
}
