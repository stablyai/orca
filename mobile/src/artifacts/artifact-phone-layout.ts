// Comments and scripts are taken whole, so a tag written inside one doesn't count.
const HEAD_PART =
  /<!--[\s\S]*?(?:-->|$)|<(script|style|title)\b[\s\S]*?(?:<\/\1|$)|<meta\b[^>]*(?:>|$)|<body[\s>]/gi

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
  for (const [part] of page.matchAll(HEAD_PART)) {
    if (/^<body/i.test(part)) {
      return false
    }
    if (
      /^<meta/i.test(part) &&
      /\sname\s*=\s*["']?viewport\b/i.test(part) &&
      /\bwidth\s*=\s*device-width\b/i.test(part)
    ) {
      return true
    }
  }
  return false
}
