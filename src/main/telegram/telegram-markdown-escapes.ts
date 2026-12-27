// Backslash escapes (`snake\_case`) as placeholders, so that escaped characters never format text.
const ESCAPE = /\\([!-/:-@[-`{-~])/g
const PLACEHOLDER = /\uE000ESC(\d+)\uE001/g

// Why: a backslash before a letter or after a root (`~\.ssh`) is a Windows path, so its others are separators too.
const WINDOWS_PATH = /\\[a-z0-9]|^["(]?(?:[a-z]:|~|\.{1,2}|%\w+%|\$(?:env:)?\w+)\\/i

export function holdMarkdownEscapes(text: string): string {
  return text.replace(/\S+/g, (word) =>
    WINDOWS_PATH.test(word)
      ? word
      : word.replace(ESCAPE, (_m, char: string) => `\uE000ESC${char.charCodeAt(0)}\uE001`)
  )
}

export function releaseMarkdownEscapes(text: string, show: (char: string) => string): string {
  return text.replace(PLACEHOLDER, (_m, code: string) => show(String.fromCharCode(Number(code))))
}
