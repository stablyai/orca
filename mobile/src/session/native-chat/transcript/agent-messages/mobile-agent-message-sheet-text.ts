// An opening fence: up to three spaces, then three or more backticks or tildes.
const OPEN_FENCE = /^ {0,3}(`{3,}|~{3,})/

function isJson(text: string): boolean {
  const trimmed = text.trim()
  if (!/^[[{]/.test(trimmed)) {
    return false
  }
  try {
    return typeof JSON.parse(trimmed) === 'object'
  } catch {
    return false
  }
}

/** The lines without the fenced blocks that hold only JSON. A block closes on a line of its own
 *  marker, at least as long; an unclosed block runs to the end and stays. */
function withoutJsonBlocks(lines: readonly string[]): string[] {
  const kept: string[] = []
  for (let at = 0; at < lines.length; at += 1) {
    const marker = OPEN_FENCE.exec(lines[at]!)?.[1]
    if (!marker) {
      kept.push(lines[at]!)
      continue
    }
    const closing = new RegExp(`^ {0,3}[${marker[0]}]{${marker.length},}\\s*$`)
    let end = lines.findIndex((line, index) => index > at && closing.test(line))
    if (end === -1) {
      kept.push(...lines.slice(at))
      break
    }
    if (!isJson(lines.slice(at + 1, end).join('\n'))) {
      kept.push(...lines.slice(at, end + 1))
    } else if (kept.at(-1)?.trim() === '' && lines[end + 1]?.trim() === '') {
      // The block's gap goes with it: one blank line, not two, where it stood.
      end += 1
    }
    at = end
  }
  return kept
}

// Markdown that only dresses a line: a heading's hashes, bold or italic marks.
function bare(line: string): string {
  return line
    .replace(/^#{1,6}\s+/, '')
    .replace(/[*_]+/g, '')
    .trim()
}

// A heading, or a line that is bold from end to end.
const HEADING = /^\s*(?:#{1,6}\s+\S|(\*\*|__)\S.*\1\s*$)/

/** The message's title when it opens with a heading that says its preview, else null: only then does
 *  the sheet's header take that line, so ordinary prose and links stay in the body. */
export function mobileAgentMessageSheetTitle(text: string, preview: string | null): string | null {
  if (!preview) {
    return null
  }
  const first = text.split('\n').find((line) => line.trim() !== '')
  return first && HEADING.test(first) && bare(first) === bare(preview) ? preview : null
}

/** A message as its sheet reads it: without the title the sheet's header already shows, and without
 *  the machine result a worker hands back as JSON, which no one reads on a phone. */
export function mobileAgentMessageSheetText(text: string, title: string | null): string {
  const lines = withoutJsonBlocks(text.split('\n'))
  if (title) {
    const first = lines.findIndex((line) => line.trim() !== '')
    if (first !== -1 && HEADING.test(lines[first]!) && bare(lines[first]!) === bare(title)) {
      lines.splice(first, 1)
    }
  }
  return lines.join('\n').trim()
}
