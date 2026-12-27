import {
  MAX_WINDOWS_PATH_LENGTH,
  MAX_WINDOWS_PATH_ROOT_LENGTH,
  windowsPathLength
} from '#shared/markdown/windows-path-text'

// Backslash escapes (`snake\_case`) as placeholders, so that escaped characters never format text.
const ESCAPE = /\\([!-/:-@[-`{-~])/g
const PLACEHOLDER = /\uE000ESC(\d+)\uE001/g

// Why: Markdown never escapes a letter or digit, so a word that does (`app\[slug]\page.tsx`) is a Windows path.
const PATH_SEPARATOR = /\\[a-z0-9]/i

export function holdMarkdownEscapes(text: string): string {
  if (!text.includes('\\')) {
    return text
  }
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
      return at < pathEnd ? escape : `\uE000ESC${char.charCodeAt(0)}\uE001`
    })
  })
}

export function releaseMarkdownEscapes(text: string, show: (char: string) => string): string {
  return text.replace(PLACEHOLDER, (_m, code: string) => show(String.fromCharCode(Number(code))))
}
