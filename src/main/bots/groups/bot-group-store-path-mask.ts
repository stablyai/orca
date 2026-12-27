import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../../shared/agent-session/agent-session-attachments'
import { isAgentInlineImagePath } from '#shared/native-chat/input/composer/agent-inline-image-types'

// Masks this computer's attachment-store paths in words sent to another computer, in one pass: the
// store's folder and upload id are found first, then each path is widened to its root and its end,
// so a long run of text is never rescanned.

const STORE_ENTRY = new RegExp(`${AGENT_SESSION_ATTACHMENTS_DIR_NAME}[\\\\/]+[0-9a-f-]{36}`, 'gi')
const PATH_END = /[\s"]/
const QUOTED_PATH_END = /["\r\n]/
const ROOT_BOUNDARY = /[\s"'([]/
const SLASH = /[\\/]/

/** Each attachment-store path in `words` replaced by `mask`: the whole path from its root, even
 *  when a folder name has spaces ("/Users/Alice Smith/…"), or, written without a root, from its
 *  first character. */
export function maskStorePaths(
  words: string,
  mask: string,
  attachedPaths?: readonly string[]
): string {
  let masked = ''
  let last = 0
  let quoteEnd = 0
  for (const entry of words.matchAll(STORE_ENTRY)) {
    if (entry.index < last) {
      continue
    }
    const start = pathStart(words, entry.index, last)
    const entryEnd = entry.index + entry[0].length
    let end = entryEnd
    while (end < words.length && !PATH_END.test(words[end])) {
      end++
    }
    // One quoted question can name several paths. Find its closing quote only once.
    if (words[start - 1] === '"') {
      let close = end
      while (close < words.length && !QUOTED_PATH_END.test(words[close])) {
        close++
      }
      quoteEnd = words[close] === '"' ? close : 0
    }
    const quoted = start < quoteEnd
    // The composer uses @"..." for a single file reference.
    const fileReference = quoted && words[start - 1] === '"' && words[start - 2] === '@'
    const known =
      attachedPaths && !fileReference ? attachedPathEnd(words, start, attachedPaths, quoted) : 0
    if (quoted) {
      end =
        known >= entryEnd && known <= quoteEnd ? quotedImageEnd(words, known, quoteEnd) : quoteEnd
    } else {
      end = Math.max(end, known)
    }
    masked += words.slice(last, start) + mask
    last = end
  }
  return masked + words.slice(last)
}

/** In quoted prose, a comma and space after an image separate the instruction.
 *  Match the longest attachment first since its own name may contain commas. */
function instructionFollows(words: string, at: number): boolean {
  return words[at] === ',' && /\s/.test(words[at + 1] ?? '')
}

/** Two copies of the same image can share a folder. In "a.png private copy.png", even an
 *  attached a.png can be a prefix. */
function quotedImageEnd(words: string, known: number, quoteEnd: number): number {
  // Don't fall back to a shorter attachment when punctuation follows the longer name.
  // A joined suffix such as ".private copy.png" may still be part of a single file.
  const next = words[known]
  if (instructionFollows(words, known) || /[<>:|?*]/.test(next)) {
    return known
  }
  if (!PATH_END.test(next) && !(/\p{P}/u.test(next) && PATH_END.test(words[known + 1]))) {
    return quoteEnd
  }
  // Look for extensions up to the next path, closing quote or character the store strips from names.
  // eslint-disable-next-line no-control-regex -- same controls as sanitizeAgentSessionAttachmentName
  const parts = /[\\/\u0000-\u001f\u007f<>:"|?*]|\.\w+/g
  parts.lastIndex = known
  let end = known
  for (const part of words.matchAll(parts)) {
    const token = part[0]
    if (!token.startsWith('.')) {
      break
    }
    if (isAgentInlineImagePath(`image${token}`)) {
      end = part.index + token.length
      if (instructionFollows(words, end)) {
        break
      }
    }
  }
  return end
}

/** The longest matching path attached to this post, including spaces in its file name. */
function attachedPathEnd(
  words: string,
  start: number,
  attachedPaths: readonly string[],
  quoted: boolean
): number {
  let matched = 0
  for (const path of attachedPaths) {
    const after = start + path.length
    if (
      after > matched &&
      words.startsWith(path, start) &&
      (quoted || after === words.length || PATH_END.test(words[after]))
    ) {
      matched = after
    }
  }
  return matched
}

/** Where the path holding the store folder at `at` begins, no earlier than `floor`: its leftmost
 *  root on the same line and outside quotes when the folder follows a slash, else its word. */
function pathStart(words: string, at: number, floor: number): number {
  let word = at
  while (word > floor && !PATH_END.test(words[word - 1])) {
    word--
  }
  if (at === 0 || !SLASH.test(words[at - 1])) {
    return word
  }
  let root = -1
  for (
    let index = at - 1;
    index >= floor && words[index] !== '\n' && words[index] !== '"';
    index--
  ) {
    if (isRoot(words, index)) {
      root = index
    }
  }
  return root === -1 ? word : Math.min(root, word)
}

/** A path root at `index`: `/`, `\`, `~/` or a drive (`C:\`), at the start or after a space,
 *  quote or bracket. */
function isRoot(words: string, index: number): boolean {
  if (index > 0 && !ROOT_BOUNDARY.test(words[index - 1])) {
    return false
  }
  const char = words[index]
  return (
    SLASH.test(char) ||
    (char === '~' && SLASH.test(words[index + 1] ?? '')) ||
    (/[A-Za-z]/.test(char) && words[index + 1] === ':' && SLASH.test(words[index + 2] ?? ''))
  )
}
