import { isBackslashEscaped } from '#shared/text/prose-url-boundary'

const WHITESPACE = /\s/

/** Puts pasted arguments on one line, so words on two lines stay two words. */
export function joinArgumentLines(text: string): string {
  const joined = text.replace(
    /('[^']*'|"(?:\\[^]|[^"\\])*")|(\\[^\S\r\n](?=[\r\n]))|\\[^\r\n]|(?<!\S)[\\`^](?=[\r\n])/g,
    (part: string, quoted?: string, escapedSpaceAtEnd?: string) => {
      if (quoted) {
        // Shells differ on signs inside quotes, so none is removed there; `\` joins lines only in double quotes.
        return joinLines(quoted, quoted.startsWith('"') ? 'double' : 'single')
      }
      if (escapedSpaceAtEnd) {
        return `${escapedSpaceAtEnd} `
      }
      // A lone sign is a shell's line continuation: `\`, or PowerShell's and cmd's own.
      return part.length === 1 ? '' : part
    }
  )
  return joinLines(joined, 'unquoted')
}

function joinLines(text: string, quoting: 'single' | 'double' | 'unquoted'): string {
  return text.replace(/[\r\n]+/g, (breaks: string, at: number, all: string) => {
    const before = all[at - 1] ?? ' '
    const after = all[at + breaks.length] ?? ' '
    if (WHITESPACE.test(before) || WHITESPACE.test(after)) {
      return ''
    }
    if (
      before === '\\' &&
      (quoting === 'double' || (quoting === 'unquoted' && isBackslashEscaped(all, at)))
    ) {
      return ''
    }
    return ' '
  })
}
