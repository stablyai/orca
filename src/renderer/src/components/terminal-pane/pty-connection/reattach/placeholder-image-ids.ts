const PLACEHOLDER = '\u{10EEEE}'
const SGR_AFTER_CSI = /([\d;:]*)m/y

export function hasPlaceholderCells(ansi: string): boolean {
  return ansi.includes(PLACEHOLDER)
}

/** The image id a foreground colour spells, 0 for the default colour; undefined when unchanged. */
function foregroundAfter(params: string): number | undefined {
  const fields = params.split(';')
  let foreground: number | undefined
  for (let index = 0; index < fields.length; index++) {
    const colonForm = fields[index].includes(':')
    const [code, ...colonArgs] = fields[index].split(':').map(Number)
    if (code === 0 || code === 39) {
      foreground = 0
    } else if (code >= 30 && code <= 37) {
      foreground = code - 30
    } else if (code >= 90 && code <= 97) {
      foreground = code - 82
    } else if (code === 38 || code === 48 || code === 58) {
      const args = colonForm
        ? colonArgs
        : fields.slice(index + 1, index + (fields[index + 1] === '2' ? 5 : 3)).map(Number)
      index += colonForm ? 0 : args.length
      if (code === 38) {
        const channels = args[0] === 2 ? args.slice(1).slice(-3) : args.slice(1, 2)
        foreground = channels.reduce((id, channel) => id * 256 + channel, 0)
      }
    }
  }
  return foreground
}

function lastForeground(ansi: string): number | undefined {
  for (let end = ansi.length; end > 0;) {
    const start = ansi.lastIndexOf('\x1b[', end - 1)
    if (start === -1) {
      return undefined
    }
    SGR_AFTER_CSI.lastIndex = start + 2
    const params = SGR_AFTER_CSI.exec(ansi)?.[1]
    const foreground = params === undefined ? undefined : foregroundAfter(params)
    if (foreground !== undefined) {
      return foreground
    }
    end = start
  }
  return undefined
}

/** Low 24 bits of each Kitty image id the text's placeholder cells name with their colour. */
export function readPlaceholderImageIds(ansi: string): Set<number> {
  const ids = new Set<number>()
  let foreground = 0
  let from = 0
  for (let at = ansi.indexOf(PLACEHOLDER); at !== -1; at = ansi.indexOf(PLACEHOLDER, from)) {
    foreground = lastForeground(ansi.slice(from, at)) ?? foreground
    if (foreground > 0) {
      ids.add(foreground)
    }
    from = at + PLACEHOLDER.length
  }
  return ids
}
