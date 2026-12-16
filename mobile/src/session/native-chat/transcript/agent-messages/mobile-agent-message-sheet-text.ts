// A fenced block, its language tag on the opening line.
const FENCE = /```[^\n]*\n([\s\S]*?)```/g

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

// Markdown that only dresses a line: a heading's hashes, bold or italic marks.
function bare(line: string): string {
  return line
    .replace(/^#{1,6}\s+/, '')
    .replace(/[*_]+/g, '')
    .trim()
}

/** A message as its sheet reads it: without the title the sheet's header already shows, and without
 *  the machine result a worker hands back as JSON, which no one reads on a phone. */
export function mobileAgentMessageSheetText(text: string, title: string | null): string {
  let body = text.replace(FENCE, (block, inner: string) => (isJson(inner) ? '' : block))
  if (title) {
    const lines = body.split('\n')
    const first = lines.findIndex((line) => line.trim() !== '')
    if (first !== -1 && bare(lines[first]!) === bare(title)) {
      lines.splice(first, 1)
      body = lines.join('\n')
    }
  }
  return body.replace(/\n{3,}/g, '\n\n').trim()
}
