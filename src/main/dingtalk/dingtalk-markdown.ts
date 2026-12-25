const MESSAGE_BYTES = 3_500

export function splitDingTalkMarkdown(markdown: string, limit = MESSAGE_BYTES): string[] {
  const chunks: string[] = []
  let part = ''
  let fence: { marker: string; opening: string } | undefined
  const end = () => (fence ? `\n${fence.marker}` : '')
  const flush = () => {
    const content = part.endsWith('\n') ? part.slice(0, -1) : part
    if (content.trim()) {
      chunks.push(`${content}${end()}`)
    }
    part = fence?.opening ?? ''
  }
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    const marker = match?.[1]
    const tail = match?.[2] ?? ''
    const opens = !fence && marker && !(marker.startsWith('`') && tail.includes('`'))
    const closes =
      fence &&
      marker?.[0] === fence.marker[0] &&
      marker.length >= fence.marker.length &&
      !tail.trim()
    if (marker && (opens || closes) && Buffer.byteLength(line) + marker.length + 5 < limit / 2) {
      if (Buffer.byteLength(`${part}${line}\n${end()}`) + (opens ? marker.length + 1 : 0) > limit) {
        flush()
      }
      part += `${line}\n`
      fence = opens ? { marker, opening: `${line}\n` } : undefined
      continue
    }
    const newline = `${line}\n`
    if (Buffer.byteLength(part + newline + end()) > limit && part !== (fence?.opening ?? '')) {
      flush()
    }
    if (Buffer.byteLength(part + newline + end()) <= limit) {
      part += newline
      continue
    }
    let bytes = Buffer.byteLength(part + end())
    for (const character of newline) {
      const size = Buffer.byteLength(character)
      if (bytes + size > limit) {
        flush()
        bytes = Buffer.byteLength(part + end())
      }
      part += character
      bytes += size
    }
  }
  if (part.trim()) {
    flush()
  }
  return chunks
}
