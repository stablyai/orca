import { fetch } from 'expo/fetch'

// Comments and scripts are taken whole, so a tag written inside one doesn't count.
const HEAD_PART =
  /<!--[\s\S]*?(?:-->|$)|<(script|style|title)\b[\s\S]*?(?:<\/\1|$)|<meta\b[^>]*(?:>|$)|<body[\s>]/gi
const HEAD_MAX_BYTES = 256 * 1024

/** Reads a page until `answer` has one, and no further: an artifact can be many MB, and the web view is loading it too. */
async function readPage<T>(
  url: string,
  signal: AbortSignal,
  answer: (page: string, whole: boolean) => T | undefined
): Promise<T | undefined> {
  // Cancelling the reader alone leaves the rest downloading.
  const request = new AbortController()
  const stop = () => request.abort()
  signal.addEventListener('abort', stop)
  try {
    signal.throwIfAborted()
    const response = await fetch(url, { signal: request.signal, credentials: 'omit' })
    const reader = response.body?.getReader()
    if (!response.ok || !reader) {
      throw new Error(`The artifact answered ${response.status}`)
    }
    // The tags are ASCII, so a letter split between two chunks doesn't matter.
    const decoder = new TextDecoder()
    let page = ''
    let bytes = 0
    for (;;) {
      const { done, value } = await reader.read()
      page += value ? decoder.decode(value) : ''
      bytes += value?.byteLength ?? 0
      const found = answer(page, done)
      if (found !== undefined || done || bytes >= HEAD_MAX_BYTES) {
        return found
      }
    }
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
  }
}

function headAsksForPhoneWidth(page: string, whole: boolean): boolean | undefined {
  for (const { 0: part, index } of page.matchAll(HEAD_PART)) {
    if (!whole && index + part.length === page.length) {
      // It may go on in the next chunk.
      return undefined
    }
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
  return whole ? false : undefined
}

/** Whether an artifact asks for the phone's width. The share page frames it from another origin, so its tags are read here. */
export async function asksForPhoneWidth(previewUrl: string, signal: AbortSignal): Promise<boolean> {
  const frame = await readPage(
    previewUrl,
    signal,
    (page) => /<iframe\b[^>]*\ssrc="([^"]+)"/i.exec(page)?.[1]
  )
  if (!frame) {
    return true
  }
  const artifactUrl = new URL(frame.replaceAll('&amp;', '&'), previewUrl).href
  return (await readPage(artifactUrl, signal, headAsksForPhoneWidth)) ?? false
}
