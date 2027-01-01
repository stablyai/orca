import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../../shared/agent-session/agent-session-attachments'

// Masks this computer's attachment-store paths in words sent to another computer, in one pass: the
// store's folder and upload id are found first, then each path is widened to its root and its end,
// so a long run of text is never rescanned.

const STORE_ENTRY = new RegExp(`${AGENT_SESSION_ATTACHMENTS_DIR_NAME}[\\\\/]+[0-9a-f-]{36}`, 'gi')
const PATH_END = /[\s"]/
const ROOT_BOUNDARY = /[\s"'([]/
const SLASH = /[\\/]/
// Roots with no space before them, as in Chinese or Japanese prose, `path:/home` or an escaped newline.
// A home or volume folder, `~/`, a drive, or any named folder after a mark that opens a path is a sure
// root. A named folder right after a word is a guess, used only when there is no sure one: it may be
// the middle of a path, and starting there would show the user name before it.
const GLUED_ROOT =
  /(?:(?<=\\[nrt])|(?<![a-z\d\\/]))(?!\\[nrt])(?:~[\\/]|[a-z]:[\\/]|(?:[\\/]{1,4}[\w.$-]+){0,4}[\\/]{1,4}(?:users|home|volumes)[\\/]|(?<=\\[nrt]|[:;,=<>|`\p{Ps}\p{Pi}\uFF0C\uFF1A\uFF1B\u3001\u3002])[\\/]{1,4}[\w.$-]+[\\/])/giu
const GLUED_FOLDER = /(?<![a-z\d.\\/])(?!\\[nrt])[\\/]{1,4}[\w.$-]+[\\/]/gi
const WEB_ADDRESS = /https?:\/\/[\w.~%-]+(?::\d+)?[\w.~%/-]*/gi

/** Each attachment-store path in `words` replaced by `mask`: the whole path from its root, even
 *  when a folder name has spaces ("/Users/Alice Smith/…"), or, written without a root, from its
 *  first character. */
export function maskStorePaths(words: string, mask: string): string {
  let masked = ''
  let last = 0
  for (const entry of words.matchAll(STORE_ENTRY)) {
    if (entry.index < last) {
      continue
    }
    const start = pathStart(words, entry.index, last)
    let end = entry.index + entry[0].length
    while (end < words.length && !PATH_END.test(words[end])) {
      end++
    }
    masked += words.slice(last, start) + mask
    last = end
  }
  return masked + words.slice(last)
}

/** Where the path holding the store folder at `at` begins, no earlier than `floor`: its leftmost
 *  root on the same line and outside quotes when the folder follows a slash, else the nearest root
 *  glued to other words, else its word. */
function pathStart(words: string, at: number, floor: number): number {
  let word = at
  while (word > floor && !PATH_END.test(words[word - 1])) {
    word--
  }
  if (at === 0 || !SLASH.test(words[at - 1])) {
    return word
  }
  let root = -1
  let index = at - 1
  for (; index >= floor && words[index] !== '\n' && words[index] !== '"'; index--) {
    if (isRoot(words, index)) {
      root = index
    }
  }
  if (root === -1) {
    root = gluedRoot(words, index + 1, at)
  }
  return root === -1 ? word : Math.min(root, word)
}

/** The last root between `from` and `to` that other words touch and that is in no web address, or -1.
 *  The last, so that an unrelated path earlier on the line, and the words after it, are kept. */
function gluedRoot(words: string, from: number, to: number): number {
  const line = words.slice(from, to).replace(WEB_ADDRESS, (address) => ' '.repeat(address.length))
  const root = [...line.matchAll(GLUED_ROOT)].at(-1) ?? [...line.matchAll(GLUED_FOLDER)].at(-1)
  return root ? from + root.index : -1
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
