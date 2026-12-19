// monaco-vim's insert-mode matcher drops partial prefixes, so longer sequences never fire.
export const VIM_INSERT_ESCAPE_LENGTH = 2

/** Returns the sequence to map, '' for off, or null when the input can't be mapped. */
export function normalizeVimInsertEscape(value: string | undefined): string | null {
  const trimmed = (value ?? '').trim()
  if (trimmed === '') {
    return ''
  }
  const chars = [...trimmed]
  if (chars.length !== VIM_INSERT_ESCAPE_LENGTH) {
    return null
  }
  // `<` starts Vim key notation and a leading `:` makes an Ex mapping, which can't be insert-only.
  if (chars[0] === ':') {
    return null
  }
  return chars.every((char) => /^[\x21-\x7e]$/.test(char) && char !== '<') ? trimmed : null
}
