export function unwrapLumoPastedText(text: string): string {
  const lastClosingTag = new Map<string, number>()
  for (const closing of text.matchAll(/\n<\/pasted id="[0-9a-fA-F]{8}">/g)) {
    lastClosingTag.set(closing[0], closing.index)
  }
  if (!lastClosingTag.size) {
    return text
  }

  const parts: string[] = []
  let cursor = 0
  for (const opening of text.matchAll(/<pasted id="([0-9a-fA-F]{8})">\n/g)) {
    if (opening.index < cursor) {
      continue
    }
    const start = opening.index + opening[0].length
    const closingTag = `\n</pasted id="${opening[1]}">`
    if ((lastClosingTag.get(closingTag) ?? -1) < start) {
      continue
    }
    const end = text.indexOf(closingTag, start)
    parts.push(text.slice(cursor, opening.index), text.slice(start, end))
    cursor = end + closingTag.length
  }
  parts.push(text.slice(cursor))
  return parts.join('')
}
