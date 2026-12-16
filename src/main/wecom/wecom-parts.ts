// Leave room for closing and reopening a Markdown code fence in a 4,000-byte message.
export function weComParts(text: string): string[] {
  if (Buffer.byteLength(text) <= 4000) {
    return [text]
  }
  const parts: string[] = []
  const bytes = Buffer.from(text)
  let start = 0
  let fenced = false
  while (start < bytes.length) {
    let end = Math.min(bytes.length, start + 3984)
    if (end < bytes.length) {
      while ((bytes[end]! & 0xc0) === 0x80) {
        end--
      }
      const line = bytes.subarray(start, end).lastIndexOf(10)
      if (line >= 1992) {
        end = start + line + 1
      }
    }
    const chunk = bytes.toString('utf8', start, end)
    const prefix = fenced ? '```\n' : ''
    if ((chunk.match(/^ *```/gm)?.length ?? 0) % 2) {
      fenced = !fenced
    }
    parts.push(prefix + chunk + (fenced && end < bytes.length ? '\n```' : ''))
    start = end
  }
  return parts
}

export async function deliverWeComParts(
  text: string,
  acknowledged: number,
  send: (part: string, index: number) => Promise<void>,
  checkpoint: (count: number) => void
): Promise<void> {
  const parts = weComParts(text)
  for (let i = acknowledged; i < parts.length; i++) {
    await send(parts[i]!, i)
    checkpoint(i + 1)
  }
}
