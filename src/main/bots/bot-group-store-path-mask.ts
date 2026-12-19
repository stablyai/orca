import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../shared/agent-session/agent-session-attachments'
import { skipMarkdownBacktickRun } from '../../shared/markdown/markdown-code-span-scanner'
import { indexCodeSpans } from '../../shared/markdown/markdown-plain-delimiters'

// Masks this computer's attachment-store paths in words sent to another computer, in one pass: the
// store's folder and upload id are found first, then each path is widened to its root and its end,
// so a long run of text is never rescanned.

const STORE_ENTRY = new RegExp(`${AGENT_SESSION_ATTACHMENTS_DIR_NAME}[\\\\/]+[0-9a-f-]{36}`, 'gi')
const PATH_END = /[\s"]/
const ROOT_BOUNDARY = /[\s"'([]/
const SLASH = /[\\/]/

/** Each attachment-store path in `words` replaced by `mask`: the whole path from its root, even
 *  when a folder name has spaces ("/Users/Alice Smith/…"), or, written without a root, from its
 *  first character. */
export function maskStorePaths(words: string, mask: string): string {
  const codeSpans = indexCodeSpans(words).entries()
  let codeSpan = codeSpans.next().value
  let codeOpen = -1
  let codeStart = -1
  let codeEnd = -1
  let masked = ''
  let last = 0
  for (const entry of words.matchAll(STORE_ENTRY)) {
    if (entry.index < last) {
      continue
    }
    while (codeSpan && codeSpan[0] < entry.index) {
      const [open, close] = codeSpan
      codeSpan = codeSpans.next().value
      if (open > 0 && !ROOT_BOUNDARY.test(words[open - 1])) {
        continue
      }
      codeOpen = open
      codeStart = skipMarkdownBacktickRun(words, open)
      codeEnd = close - (codeStart - open)
    }
    let end = entry.index + entry[0].length
    const inCode =
      end <= codeEnd &&
      (isRoot(words, codeStart, codeStart) || !hasEarlierRoot(words, codeOpen, last))
    const start = pathStart(words, entry.index, last, inCode ? codeStart : -1)
    const ceiling = inCode ? codeEnd : words.length
    while (end < ceiling && !PATH_END.test(words[end])) {
      end++
    }
    masked += words.slice(last, start) + mask
    last = end
  }
  return masked + words.slice(last)
}

function hasEarlierRoot(words: string, before: number, floor: number): boolean {
  for (
    let index = before - 1;
    index >= floor && words[index] !== '\n' && words[index] !== '"';
    index--
  ) {
    if (isRoot(words, index, -1)) {
      return true
    }
  }
  return false
}

/** Where the path holding the store folder at `at` begins, no earlier than `floor`: its leftmost
 *  root on the same line and outside quotes when the folder follows a slash, else its word. */
function pathStart(words: string, at: number, last: number, codeStart: number): number {
  const floor = Math.max(last, codeStart)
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
    if (isRoot(words, index, codeStart)) {
      root = index
    }
  }
  return root === -1 ? word : Math.min(root, word)
}

/** A path root at `index`: `/`, `\`, `~/` or a drive (`C:\`), at the start or after a space,
 *  quote or bracket. */
function isRoot(words: string, index: number, codeStart: number): boolean {
  if (index > 0 && index !== codeStart && !ROOT_BOUNDARY.test(words[index - 1])) {
    return false
  }
  const char = words[index]
  return (
    SLASH.test(char) ||
    (char === '~' && SLASH.test(words[index + 1] ?? '')) ||
    (/[A-Za-z]/.test(char) && words[index + 1] === ':' && SLASH.test(words[index + 2] ?? ''))
  )
}
