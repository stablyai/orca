// A moved bot's old and new item numbers, kept as a note in its memory: the first turn says them
// once, and a bot that moves again keeps every move's list beside the others.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export type BotMoveNumbers = { source: string; at: Date; numbers: Record<number, number> }

/** The note's text, or null when no item number changed. */
export function botMoveNumbersNoteText(input: BotMoveNumbers): string | null {
  const renumbered = Object.entries(input.numbers).filter(([from, to]) => Number(from) !== to)
  if (renumbered.length === 0) {
    return null
  }
  return [
    `# Moved from ${input.source} on ${input.at.toISOString().slice(0, 10)}`,
    '',
    'My items got new numbers on this computer (old → new):',
    '',
    ...renumbered.map(([from, to]) => `- #${from} → #${to}`),
    ''
  ].join('\n')
}

/** Writes the note into the home's memory folder, never over a file already there. Returns its
 *  path in the home, or null when no number changed. */
export async function writeBotMoveNumbersNote(
  home: string,
  input: BotMoveNumbers
): Promise<string | null> {
  const text = botMoveNumbersNoteText(input)
  if (text === null) {
    return null
  }
  const computer =
    input.source
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'another-computer'
  const base = `${input.at.toISOString().slice(0, 10)}-moved-from-${computer}`
  await mkdir(join(home, 'memory'), { recursive: true })
  for (let count = 1; ; count += 1) {
    const name = `memory/${base}${count === 1 ? '' : `-${count}`}.md`
    const written = await writeFile(join(home, name), text, { flag: 'wx' }).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') {
          throw error
        }
        return false
      }
    )
    if (written) {
      return name
    }
  }
}
