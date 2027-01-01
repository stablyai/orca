import {
  AGENT_SESSION_ATTACHMENT_NAME_MAX_BYTES,
  AGENT_SESSION_ATTACHMENTS_DIR_NAME
} from '../../../shared/agent-session/agent-session-attachments'

// Masks this computer's attachment-store paths in words sent to another computer, in one pass: the
// store's folder and upload id are found first, then each path is widened to its root and its end,
// so a long run of text is never rescanned. Chinese and Japanese put no space after a path, so the
// words that follow its file name are then given back, but never any that could hold a folder name.

const STORE_ENTRY_SOURCE = `${AGENT_SESSION_ATTACHMENTS_DIR_NAME}[\\\\/]+[0-9a-f-]{36}`
const STORE_ENTRY = new RegExp(STORE_ENTRY_SOURCE, 'gi')
const PATH_END = /[\s"]/
const ROOT_BOUNDARY = /[\s"'([]/
const SLASH = /[\\/]/
/** The file name right after the last upload id, with no folder in between. */
const FILE_NAME = new RegExp(`^(?:.*${STORE_ENTRY_SOURCE})?/+([^/]+)$`, 'is')
// The store replaces these in the names it saves.
const NOT_IN_FILE_NAME = /[<>:|?*]/
const EXTENSION = /\.(?=\d*[a-z])[a-z\d]{1,15}(?![a-z\d])/gi
const CJK =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303F\u30FB\u30FC\uFF01-\uFF65]/u
const PUNCTUATION = /[\p{P}\p{S}]/u
const BEFORE_ROOT = /[\s'~:\uFF1A\p{Ps}]/u
const LINE_LOOKAHEAD = 255

/** Each attachment-store path in `words` replaced by `mask`: the whole path from its root, even
 *  when a folder name has spaces ("/Users/Alice Smith/…"), or, written without a root, from its
 *  first character. */
export function maskStorePaths(words: string, mask: string): string {
  let masked = ''
  let last = 0
  let isJson = false
  let plain = ''
  for (const entry of words.matchAll(STORE_ENTRY)) {
    if (entry.index < last) {
      continue
    }
    if (!plain) {
      isJson = isJsonText(words)
      plain = withPlainSlashes(words, isJson)
    }
    const start = pathStart(words, entry.index, last)
    const entryEnd = entry.index + entry[0].length
    let end = entryEnd
    while (end < words.length && !PATH_END.test(words[end])) {
      end++
    }
    masked += words.slice(last, start) + mask
    const isQuoted = words[start - 1] === '"' && (!isJson || words[start - 2] === '\\')
    masked += keptAfterPath(plain, entryEnd, end, isQuoted, mask)
    last = end
  }
  return masked + words.slice(last)
}

/** Room history is sent as JSON, where a new line is `\n` and each backslash is doubled. */
function isJsonText(words: string): boolean {
  if (!/^[[{]/.test(words)) {
    return false
  }
  try {
    JSON.parse(words)
    return true
  } catch {
    return false
  }
}

/** `words`, equally long, with every path separator as `/`: any `\` left is a JSON escape. */
function withPlainSlashes(words: string, isJson: boolean): string {
  return isJson ? words.replaceAll('\\\\', '//') : words.replaceAll('\\', '/')
}

/** What to keep of the masked run from an upload id at `from` to `end`: the words after the file name
 *  and each escaped line, masked when its slash may be another path's. */
function keptAfterPath(
  plain: string,
  from: number,
  end: number,
  isQuoted: boolean,
  mask: string
): string {
  const lines = plain.slice(from, end).split(/(?=\\)/)
  let kept = ''
  for (const [index, line] of lines.entries()) {
    const isLast = index === lines.length - 1
    const escape = index > 0 ? (/^\\(?:u.{4}|.?)/.exec(line)?.[0] ?? '') : ''
    const isPlainLine = index > 0 && !line.includes('/')
    kept += escape + (index > 0 && !isPlainLine ? mask : '')
    if (isLast && startsFolderName(plain, end)) {
      continue
    }
    if (isPlainLine) {
      kept += line.slice(escape.length)
      continue
    }
    const name = index === 0 && isQuoted ? undefined : FILE_NAME.exec(line)?.[1]
    const rest = isLast ? plain.slice(end, end + LINE_LOOKAHEAD) : ''
    kept += name ? wordsAfterFileName(name, rest.split(/["\n\\]/, 1)[0]) : ''
  }
  return kept
}

/** Whether the words that stop at `end` may start a folder name with spaces: the next slash on the
 *  line follows a word, so its path has no root to begin at. */
function startsFolderName(plain: string, end: number): boolean {
  const slash = plain.indexOf('/', end)
  return (
    slash > end && !/["\n\\]/.test(plain.slice(end, slash)) && !BEFORE_ROOT.test(plain[slash - 1])
  )
}

/** `text` without the file name it starts with, or '' when it may all be the name: CJK after its last
 *  extension ends it or, without one, a CJK mark, if `restOfLine` has no sign of a longer name. */
function wordsAfterFileName(text: string, restOfLine: string): string {
  const longest = Buffer.from(text.slice(0, AGENT_SESSION_ATTACHMENT_NAME_MAX_BYTES))
    .subarray(0, AGENT_SESSION_ATTACHMENT_NAME_MAX_BYTES)
    .toString()
  const extension = [...longest.split(NOT_IN_FILE_NAME, 1)[0].matchAll(EXTENSION)].at(-1)
  const nameEnd = extension ? extension.index + extension[0].length : 0
  const cjk = text.slice(nameEnd).search(CJK)
  let end = nameEnd + cjk
  if (
    cjk === -1 ||
    (!extension && (!PUNCTUATION.test(text[end]) || /\/|\.\d*[a-z]/i.test(restOfLine)))
  ) {
    return ''
  }
  while (end > nameEnd && PUNCTUATION.test(text[end - 1])) {
    end--
  }
  return end === 0 ? '' : text.slice(end)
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
