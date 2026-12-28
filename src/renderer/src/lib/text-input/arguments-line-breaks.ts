/** Puts pasted arguments on one line, so words on two lines stay two words. */
export function joinArgumentLines(text: string): string {
  return (
    text
      // A shell's line continuation: `\`, or PowerShell's and cmd's own sign.
      .replace(/(?<=\s)[\\`^](?=[\r\n])/g, '')
      .replace(/[\r\n]+/g, (breaks: string, at: number, all: string) => {
        const before = all[at - 1] ?? ' '
        const after = all[at + breaks.length] ?? ' '
        // The shell joins the words around a `\` that touches the first one.
        return /\s|\\/.test(before) || /\s/.test(after) ? '' : ' '
      })
  )
}
