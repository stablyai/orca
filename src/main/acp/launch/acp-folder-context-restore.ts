/** Mode Orca gives a context file while it carries the bot's instructions. */
export const PRIVATE_MODE = 0o600

export type ContextFile = { text: string; mode: number }
export type Restore = { mode: number | null; noFinalNewline: boolean }

/** First line of a block: what taking it out must put back, kept in the file so a crash can't lose it. */
const RESTORE_LINE =
  /^<!-- orca:begin -->\r?\n<!-- orca:restore(?: mode=([4-7][0-7]{2}))?( no-final-newline)? -->\r?\n/

/** Every restore line right after a begin marker, for comparing blocks by their text alone. */
const RESTORE_LINES =
  /(<!-- orca:begin -->\r?\n)<!-- orca:restore(?: mode=[4-7][0-7]{2})?(?: no-final-newline)? -->\r?\n/g

export function blockRestore(block: string): Restore {
  const found = RESTORE_LINE.exec(block)
  return {
    mode: found?.[1] ? Number.parseInt(found[1], 8) : null,
    noFinalNewline: found?.[2] !== undefined
  }
}

export function restoreLine({ mode, noFinalNewline }: Restore): string {
  const fields = `${mode === null ? '' : ` mode=${mode.toString(8)}`}${noFinalNewline ? ' no-final-newline' : ''}`
  return fields ? `<!-- orca:restore${fields} -->\n` : ''
}

/** `text` with restore lines dropped, so a placed block matches whatever restore line it got. */
export function withoutRestoreLines(text: string): string {
  return text.replace(RESTORE_LINES, '$1')
}

/** The mode someone else gave the file; null for Orca's own, and on Windows, which has none. */
export function userMode(mode: number): number | null {
  const bits = mode & 0o777
  return process.platform === 'win32' || bits === PRIVATE_MODE || !(bits & 0o400) ? null : bits
}
