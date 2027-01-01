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
const URL_ESCAPED_SLASH = /%(?:25)*(?:2f|5c)/gi
const PUNCTUATION = /[\p{P}\p{S}]/u
const BEFORE_ROOT = /[\s'~:\uFF1A\p{Ps}]/u
// Up to the next separator on the line, if a folder name could be that long.
const AHEAD = /(?:[^\\/"\n]|\\u[\da-f]{4}){0,255}[\\/]{0,2}/iy
// Half of a surrogate pair also stays escaped, but breaks no line.
const LINE_BREAK = /(?=\\(?!ud))/
// Roots with no space before them, as in Chinese or Japanese prose, `path:/home` or an escaped newline.
// A home or volume folder, `~/`, a drive, or any named folder after a mark that opens a path is a sure
// root. A named folder right after a word is a guess, used only when there is no sure one: it may be
// the middle of a path, and starting there would show the user name before it.
const GLUED_ROOT =
  /(?:(?<=\\[nrt])|(?<![a-z\d\\/]))(?!\\[nrt])(?:~[\\/]|[a-z]:[\\/]|(?:[\\/]{1,4}[\w.$-]+){0,4}[\\/]{1,4}(?:users|home|volumes)[\\/]|(?<=\\[nrt]|[:;,=<>|`\p{Ps}\p{Pi}\uFF0C\uFF1A\uFF1B\u3001\u3002])[\\/]{1,4}[\w.$-]+[\\/])/giu
const GLUED_FOLDER = /(?<![a-z\d.@\\/])(?!\\[nrt])[\\/]{1,4}[\w.$-]+[\\/]/gi
const WEB_ADDRESS = /https?:\/\/[\w.~%/?#&=@:+!$*-]+/gi

/** Each attachment-store path in `words` replaced by `mask`: the whole path from its root, even
 *  when a folder name has spaces ("/Users/Alice Smith/…"), or, written without a root, from its
 *  first character. */
export function maskStorePaths(words: string, mask: string): string {
  let masked = ''
  let last = 0
  let isJson: boolean | undefined
  for (const entry of words.matchAll(STORE_ENTRY)) {
    if (entry.index < last) {
      continue
    }
    isJson ??= isJsonText(words)
    const start = pathStart(words, entry.index, last)
    const entryEnd = entry.index + entry[0].length
    let end = entryEnd
    while (end < words.length && !PATH_END.test(words[end])) {
      end++
    }
    masked += words.slice(last, start) + mask
    const isQuoted = words[start - 1] === '"' && (!isJson || words[start - 2] === '\\')
    AHEAD.lastIndex = end
    const ahead = withPlainSlashes(AHEAD.exec(words)?.[0] ?? '', isJson)
    masked += keptAfterPath(
      withPlainSlashes(words.slice(entryEnd, end), isJson),
      ahead.split(/["\n]|\\(?!ud)/, 1)[0],
      isQuoted,
      mask
    )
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

/** `words` with every path separator as `/`, however a URL or JSON escapes it: any `\` left is another
 *  JSON escape. */
function withPlainSlashes(words: string, isJson: boolean): string {
  const unescaped = isJson
    ? words.replace(/\\[\\/]|(?:\\u[\da-f]{4})+/gi, (escape) =>
        escape.startsWith('\\u')
          ? JSON.stringify(JSON.parse(`"${escape}"`))
              .slice(1, -1)
              .replaceAll('\\\\', '//')
          : '//'
      )
    : words.replaceAll('\\', '/')
  return unescaped.replace(URL_ESCAPED_SLASH, '/')
}

/** What to keep of the masked `run` after an upload id: the words after the file name and each escaped
 *  line, masked when its slash may be another path's. `ahead` is the line after the run. */
function keptAfterPath(run: string, ahead: string, isQuoted: boolean, mask: string): string {
  const lines = run.split(LINE_BREAK)
  let kept = ''
  for (const [index, line] of lines.entries()) {
    const isLast = index === lines.length - 1
    const escape = index > 0 ? (/^\\(?:u.{4}|.?)/.exec(line)?.[0] ?? '') : ''
    const isPlainLine = index > 0 && !line.includes('/')
    kept += escape + (index > 0 && !isPlainLine ? mask : '')
    if (isLast && startsFolderName(ahead)) {
      continue
    }
    if (isPlainLine) {
      kept += line.slice(escape.length)
      continue
    }
    const name = index === 0 && isQuoted ? undefined : FILE_NAME.exec(line)?.[1]
    kept += name ? wordsAfterFileName(name, isLast ? ahead : '') : ''
  }
  return kept
}

/** Whether the words before `ahead` may start a folder name with spaces: the next slash on the line
 *  follows a word, so its path has no root to begin at. */
function startsFolderName(ahead: string): boolean {
  const slash = ahead.indexOf('/')
  return slash > 0 && !BEFORE_ROOT.test(ahead[slash - 1])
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
  const between = Array.from(text.slice(nameEnd, end))
  while (PUNCTUATION.test(between.at(-1) ?? '')) {
    end -= between.pop()?.length ?? 0
  }
  return end === 0 ? '' : text.slice(end)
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
