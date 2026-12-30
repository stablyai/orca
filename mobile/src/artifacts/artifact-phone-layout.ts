async function readPage(url: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal, credentials: 'omit' })
  if (!response.ok) {
    throw new Error(`The artifact answered ${response.status}`)
  }
  return response.text()
}

/** Whether an artifact asks for the phone's width. The share page frames it from another origin, so its tags are read here. */
export async function asksForPhoneWidth(previewUrl: string, signal: AbortSignal): Promise<boolean> {
  const frame = /<iframe\b[^>]*\ssrc="([^"]+)"/i.exec(await readPage(previewUrl, signal))?.[1]
  if (!frame) {
    return true
  }
  const page = await readPage(new URL(frame.replaceAll('&amp;', '&'), previewUrl).href, signal)
  const [head = ''] = page.split(/<body[\s>]/i, 1)
  return (head.match(/<meta\b[^>]*>/gi) ?? []).some(
    (tag) => /\bviewport\b/i.test(tag) && /\bwidth\s*=\s*device-width\b/i.test(tag)
  )
}
