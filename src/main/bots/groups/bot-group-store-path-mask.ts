import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '#shared/agent-session/agent-session-attachments'
import { isAgentInlineImagePath } from '#shared/native-chat/input/composer/agent-inline-image-types'

// Masks this computer's attachment-store paths in words sent to another computer, in one pass: the
// store's folder and upload id are found first, then each path is widened to its root and its end,
// so a long run of text is never rescanned. A file known to be in the store gives its exact root and
// name. Any other path may have spaces in its folders, and its name may hold any words that touch it,
// so those are masked too.

const STORE_ENTRY = new RegExp(`${AGENT_SESSION_ATTACHMENTS_DIR_NAME}[\\\\/]+([0-9a-f-]{36})`, 'gi')
const PATH_END = /[\s"]/
const ROOT_BOUNDARY = /[\s"'([]/
const SLASH = /[\\/]/
const SLASHES = /[\\/]+/y
/** What may come right before a known root: a space or a mark that opens a path. Any other character
 *  may end a folder name of a longer path ("/Volumes/备份/Users/…"). */
const BEFORE_KNOWN_ROOT = /(?:^|[\s"'`:;,=<>|\p{Ps}\p{Pi}\uFF0C\uFF1A\uFF1B\u3001\u3002]|\\[nrt])$/u
const URL_ESCAPED_SLASH = /%(?:25)*(?:2f|5c)/gi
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

/** The upload ids of every attachment-store path in `words`, whatever its root. */
export function storeUploadIds(words: string): Set<string> {
  return new Set(Array.from(words.matchAll(STORE_ENTRY), (entry) => entry[1].toLowerCase()))
}

type KnownFile = { root: string; name: string }

/** Each attachment-store path in `words` replaced by `mask`: a path in `knownPaths` exactly, any other
 *  from its root, even when a folder name has spaces ("/Users/Alice Smith/…"), or, written without a
 *  root, from its first character. */
export function maskStorePaths(
  words: string,
  mask: string,
  knownPaths: readonly string[] = []
): string {
  const entries = [...words.matchAll(STORE_ENTRY)]
  if (entries.length === 0) {
    return words
  }
  const isJson = isJsonText(words)
  const known = knownFilesByUpload(knownPaths, isJson)
  const paths = entries.map((entry) => {
    const files = known.get(entry[1].toLowerCase()) ?? []
    const entryEnd = entry.index + entry[0].length
    return {
      at: entry.index,
      entryEnd,
      knownStart: knownRootStart(words, entry.index, files),
      knownEnd: knownNameEnd(words, entryEnd, files)
    }
  })
  let masked = ''
  let last = 0
  let quoteEnd = 0
  for (const [index, { at, entryEnd, knownStart, knownEnd }] of paths.entries()) {
    if (at < last) {
      continue
    }
    const start = maskStart(words, at, last, knownStart)
    // A quoted name may contain spaces. One question may quote several files together.
    if (!isJson && words[start - 1] === '"') {
      let close = entryEnd
      while (close < words.length && !/["\r\n]/.test(words[close])) {
        close++
      }
      quoteEnd = words[close] === '"' ? close : 0
    }
    let nameEnd = knownEnd === -1 ? entryEnd : knownEnd
    if (start < quoteEnd && knownEnd <= quoteEnd) {
      nameEnd = knownEnd === -1 ? quoteEnd : quotedImageEnd(words, knownEnd, quoteEnd)
    }
    const next = paths[index + 1]?.knownStart ?? -1
    const limit = next >= nameEnd ? next : words.length
    let end = nameEnd
    while (end < limit && !PATH_END.test(words[end])) {
      end++
    }
    AHEAD.lastIndex = end
    const ahead = withPlainSlashes(AHEAD.exec(words)?.[0] ?? '', isJson)
    masked += words.slice(last, start) + mask
    masked += keptAfterPath(
      withPlainSlashes(words.slice(nameEnd, end), isJson),
      ahead.split(/["\n]|\\(?!ud)/, 1)[0],
      knownEnd !== -1,
      mask
    )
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
  if (instructionFollows(words, known) || /[<>:|?*\uFF0C\uFF1A\u3002\uFF01\uFF1F]/.test(next)) {
    return known
  }
  if (next === '.' && !PATH_END.test(words[known + 1])) {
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

/** The known files of each upload, longest name first, spelled as `words` would. */
function knownFilesByUpload(paths: readonly string[], isJson: boolean): Map<string, KnownFile[]> {
  const spelled = (text: string) => (isJson ? JSON.stringify(text).slice(1, -1) : text)
  const files = new Map<string, KnownFile[]>()
  for (const path of paths.toSorted((a, b) => b.length - a.length)) {
    const entry = [...path.matchAll(STORE_ENTRY)].at(-1)
    if (entry) {
      const uploadId = entry[1].toLowerCase()
      const file = {
        root: spelled(path.slice(0, entry.index)),
        name: spelled(path.slice(entry.index + entry[0].length + 1))
      }
      files.set(uploadId, [...(files.get(uploadId) ?? []), file])
    }
  }
  return files
}

/** Where to mask from for the store folder at `at`: its known root, or earlier when that root may be
 *  inside a longer path. */
function maskStart(words: string, at: number, floor: number, knownStart: number): number {
  if (knownStart < floor) {
    return pathStart(words, at, floor)
  }
  return BEFORE_KNOWN_ROOT.test(words.slice(Math.max(0, knownStart - 2), knownStart))
    ? knownStart
    : Math.min(knownStart, pathStart(words, at, floor))
}

/** Where the known root right before the store folder at `at` begins, or -1. */
function knownRootStart(words: string, at: number, files: readonly KnownFile[]): number {
  const file = files.find(({ root }) => words.slice(Math.max(0, at - root.length), at) === root)
  return file ? at - file.root.length : -1
}

/** Where the known file name right after the upload id ends, or -1. */
function knownNameEnd(words: string, entryEnd: number, files: readonly KnownFile[]): number {
  SLASHES.lastIndex = entryEnd
  const nameStart = entryEnd + (SLASHES.exec(words)?.[0].length ?? 0)
  const file = files.find(({ name }) => nameStart > entryEnd && words.startsWith(name, nameStart))
  return file ? nameStart + file.name.length : -1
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

/** What to keep of the masked `run` after a path: the words that touch a known file name, and each
 *  escaped line, masked when its slash may be another path's. `ahead` is the line after the run. */
function keptAfterPath(run: string, ahead: string, isKnown: boolean, mask: string): string {
  const lines = run.split(LINE_BREAK)
  let kept = ''
  for (const [index, line] of lines.entries()) {
    const escape = /^\\(?:u.{4}|.?)/.exec(line)?.[0] ?? ''
    const touchesPath = index === 0 && !escape
    const hasSlash = line.includes('/')
    kept += escape + (hasSlash && !touchesPath ? mask : '')
    const mayStartFolder = index === lines.length - 1 && startsFolderName(ahead)
    if (!hasSlash && !mayStartFolder && (isKnown || !touchesPath)) {
      kept += line.slice(escape.length)
    }
  }
  return kept
}

/** Whether the words before `ahead` may start a folder name with spaces: the next slash on the line
 *  follows a word, so its path has no root to begin at. */
function startsFolderName(ahead: string): boolean {
  const slash = ahead.indexOf('/')
  return slash > 0 && !BEFORE_ROOT.test(ahead[slash - 1])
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
