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
// Probing every possible literal in a compact list costs up to n² lookups.
const MAX_LIST_SUFFIXES = 4
const LIST_SEPARATOR = /[,;\u3001\uFF0C\uFF1B\uFF64]/u
const LIST_PART = new RegExp(
  `${NATIVE_CHAT_QUOTED_FILE_REFERENCE.source}|${LIST_SEPARATOR.source}(?=@)`,
  'gu'
)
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
    // Only a quoted name containing whitespace would be cut short by the preceding bare token.
    const spaced = text.replace(QUOTED_FILE, (token, at: number) =>
      at > 0 && LIST_SEPARATOR.test(text[at - 1]) && /\s/.test(token) ? ` ${token}` : token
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
  const checked = new Map<string, string | null | undefined>()
  const link = async (path: string, bare: boolean, minLength = 0): Promise<number> => {
    const candidates = new Set([path])
    if (bare) {
      // Punctuation after a mention belongs to the sentence unless the name itself exists.
      const trimmed = path.replace(TRAILING_PUNCTUATION, '')
      candidates.add(trimmed)
      // Each mark is its own piece: a name may end inside a run, as in `報告（草稿）。`.
      const scanned = trimmed.slice(0, MAX_PROSE_SCAN_CHARS)
      const pieces = splitAtProseUrlTerminators(scanned).flatMap((piece, index) =>
        index % 2 === 1 ? [...piece] : [piece]
      )
      const cuts: string[] = []
      for (let end = Math.min(pieces.length - 1, MAX_PROSE_CUTS); end > 0; end--) {
        cuts.push(pieces.slice(0, end).join(''))
      }
      // Preserve the prose cuts, then try both sides of each ASCII list separator.
      for (const { index } of scanned.matchAll(/[,;](?=@)/g)) {
        if (cuts.length + 2 > MAX_PROSE_CUTS) {
          break
        }
        cuts.push(scanned.slice(0, index), scanned.slice(0, index + 1))
      }
      for (const cut of cuts) {
        candidates.add(cut).add(cut.replace(TRAILING_PUNCTUATION, ''))
      }
    }
    // A literal punctuation suffix wins over the trimmed name, e.g. `@a!,@b`.
    for (const name of [...candidates].sort((a, b) => b.length - a.length)) {
      // Shorter prefixes compete with the first name's own prose cuts. Try them together below.
      if (name.length < minLength) {
        break
      }
      if (!checked.has(name)) {
        checked.set(name, await fileInside(realRoot, name, maxBytes))
      }
      const target = checked.get(name)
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
    if (!bare || !path.includes('@')) {
      await link(path, bare)
      continue
    }
    const ends = [...token.matchAll(LIST_PART)]
      .filter((part) => !part[0].startsWith('@'))
      .map((part) => part.index)
    ends.push(token.length)
    for (let i = 0; i < ends.length; i++) {
      const start = i === 0 ? 0 : ends[i - 1] + 1
      // Only probe whole suffixes near the end, regardless of how many names came before.
      const end = i === 0 || ends.length - i <= MAX_LIST_SUFFIXES ? token.length : ends[i]
      const [part] = nativeChatTextAttachmentParts(token.slice(start, end), true, () => true)
      if (!part?.path) {
        continue
      }
      const firstLength = start + part.text.length > ends[i] ? ends[i] - start - 1 : 0
      const matched = await link(part.path, part.text === `@${part.path}`, firstLength)
      if (!matched && firstLength) {
        await link(token.slice(start + 1, ends[i]), true)
      }
      while (i + 1 < ends.length && start + matched > ends[i]) {
        i++
      }
    }
  }
  return [...links.values()]
}
