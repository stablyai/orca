import { replaceQuotedGlobs } from '#shared/markdown/markdown-glob-stars'
import {
  MAX_WINDOWS_PATH_LENGTH,
  MAX_WINDOWS_PATH_ROOT_LENGTH,
  windowsPathLength
} from '#shared/markdown/windows-path-text'
import { decodeMarkdownEntity } from '#shared/text/html-entities'

// Backslash escapes (`snake\_case`) as placeholders, so that escaped characters never format text.
const ESCAPE = /\\([!-/:-@[-`{-~])/g
const PLACEHOLDER = /\uE000ESC(\d+)\uE001/g
const ENTITY = /&(?:#x[\da-f]{1,6}|#\d{1,7}|[a-z][a-z\d]{0,31});/gi

// Why: Markdown never escapes a letter or digit, so a word that does (`app\[slug]\page.tsx`) is a Windows path.
const PATH_SEPARATOR = /\\[a-z0-9]/i

const placeholder = (char: string): string => `\uE000ESC${char.charCodeAt(0)}\uE001`

export function holdMarkdownEscapes(text: string): string {
  const held = text.includes('\\') ? holdBackslashEscapes(text) : text
  return replaceQuotedGlobs(held, (glob) => glob.replace(/[*_]/g, placeholder))
}

/** Reads `&lt;` and `&nbsp;` as their characters; punctuation and spaces never affect emphasis. */
export function holdCharacterReferences(text: string): string {
  return text.replace(ENTITY, (entity) => {
    const char = decodeMarkdownEntity(entity)
    return /^[\s!-/:-@[-`{-~]$/.test(char) ? placeholder(char) : char
  })
}

/** Reads the character references in a link address; ones that would name a placeholder stay as written. */
export function decodeMarkdownAddress(address: string): string {
  return address.replace(ENTITY, decodeMarkdownEntity)
}

function holdBackslashEscapes(text: string): string {
  return text.replace(/\S+/g, (word) => {
    if (PATH_SEPARATOR.test(word)) {
      return word
    }
    let pathEnd = 0
    return word.replace(ESCAPE, (escape, char: string, at: number) => {
      if (at >= pathEnd) {
        const before = word.slice(Math.max(0, at - MAX_WINDOWS_PATH_ROOT_LENGTH), at)
        pathEnd = at + windowsPathLength(before, word.slice(at, at + MAX_WINDOWS_PATH_LENGTH))
      }
      return at < pathEnd ? escape : placeholder(char)
    })
  })
}

export function releaseMarkdownEscapes(text: string, show: (char: string) => string): string {
  return text.replace(PLACEHOLDER, (_m, code: string) => show(String.fromCharCode(Number(code))))
}
