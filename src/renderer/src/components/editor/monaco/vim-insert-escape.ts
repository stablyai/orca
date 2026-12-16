export const MAX_VIM_INSERT_ESCAPE_LENGTH = 3

/** Returns the sequence to map, '' for off, or null when the input can't be mapped. */
export function normalizeVimInsertEscape(value: string | undefined): string | null {
  const trimmed = (value ?? '').trim()
  if (trimmed === '') {
    return ''
  }
  const chars = [...trimmed]
  // One key would shadow typing it; `<` would be parsed as Vim key notation.
  if (chars.length < 2 || chars.length > MAX_VIM_INSERT_ESCAPE_LENGTH) {
    return null
  }
  return chars.every((char) => /^[\x21-\x7e]$/.test(char) && char !== '<') ? trimmed : null
}
