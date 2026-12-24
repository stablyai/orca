const PLACEHOLDER = '\u{10EEEE}'
const CSI = '\x1b['
const COLON = 0x3a
const SEMICOLON = 0x3b
const FINAL_M = 0x6d

export function hasPlaceholderCells(ansi: string): boolean {
  return ansi.includes(PLACEHOLDER)
}

function basicForeground(code: number): number | undefined {
  if (code === 0 || code === 39) {
    return 0
  }
  if (code >= 30 && code <= 37) {
    return code - 30
  }
  return code >= 90 && code <= 97 ? code - 82 : undefined
}

/**
 * The image id left in the foreground colour by the SGR whose parameters start at `index`, 0 for the
 * default colour; undefined when it sets none. Read in place: a replay can hold a million of them.
 */
function foregroundAfterSgr(ansi: string, index: number): number | undefined {
  let foreground: number | undefined
  let value = 0
  let separator = SEMICOLON
  /** The 38, 48 or 58 whose arguments are being read. */
  let colour = 0
  let colonForm = false
  let argument = 0
  let mode = 0
  let spelled = 0
  for (; index < ansi.length; index++) {
    const char = ansi.charCodeAt(index)
    if (char >= 0x30 && char <= 0x39) {
      value = value * 10 + char - 0x30
      continue
    }
    if (char !== COLON && char !== SEMICOLON && char !== FINAL_M) {
      return undefined
    }
    if (colour !== 0) {
      argument++
      if (argument === 1) {
        mode = value
      } else {
        // The mask drops the colon form's colour-space field, which precedes the channels.
        spelled = ((spelled << 8) | value) & 0xffffff
      }
      if (colonForm ? char !== COLON : argument === (mode === 2 ? 4 : 2)) {
        foreground = colour === 38 ? spelled : foreground
        colour = 0
      }
    } else if (value === 38 || value === 48 || value === 58) {
      colour = value
      colonForm = char === COLON
      argument = 0
      spelled = 0
    } else if (separator !== COLON) {
      foreground = basicForeground(value) ?? foreground
    }
    if (char === FINAL_M) {
      return foreground
    }
    separator = char
    value = 0
  }
  return undefined
}

function lastForeground(ansi: string): number | undefined {
  let start = ansi.lastIndexOf(CSI)
  while (start !== -1) {
    const foreground = foregroundAfterSgr(ansi, start + CSI.length)
    if (foreground !== undefined) {
      return foreground
    }
    start = start === 0 ? -1 : ansi.lastIndexOf(CSI, start - 1)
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
