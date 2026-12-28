/** Puts pasted arguments on one line, so words on two lines stay two words. */
export function joinArgumentLines(text: string): string {
  const joined = text.replace(
    // Quoted text and escaped characters are matched first, so a sign inside them is not a line's end.
    /'[^']*'|"(?:\\[^]|[^"\\])*"|\\[^\r\n]|(?<=\s)[\\`^](?=[\r\n])/g,
    (part) => {
      if (part.length === 1) {
        // A shell's line continuation: `\`, or PowerShell's and cmd's own sign.
        return ''
      }
      if (part.startsWith("'")) {
        return joinLines(part, /\s/)
      }
      return part.startsWith('"') ? part.replace(/(?<=\s)\\(?=[\r\n])/g, '') : part
    }
  )
  // The shell joins the words around a `\` that touches the first one.
  return joinLines(joined, /[\s\\]/)
}

function joinLines(text: string, needsNoSpaceAfter: RegExp): string {
  return text.replace(/[\r\n]+/g, (breaks: string, at: number, all: string) => {
    const before = all[at - 1] ?? ' '
    const after = all[at + breaks.length] ?? ' '
    return needsNoSpaceAfter.test(before) || /\s/.test(after) ? '' : ' '
  })
}
