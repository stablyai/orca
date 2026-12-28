const MAX_MAILTO_LENGTH = 2048
const SAFE_RECIPIENT = /^[\w.+=-]+@[\w.-]+$/
// oxlint-disable-next-line no-control-regex -- control chars are what we reject
const UNSAFE_CHARS = /[\x00-\x1f\x7f"'`<>\s\\]|%(?:0[0-9a-f]|1[0-9a-f]|22|27|3c|3e|60|7f)/i

/** One plain recipient plus optional subject/body; anything that could add headers, attachments or args is refused. */
export function safeMailtoUrl(rawUrl: unknown): string | null {
  if (
    typeof rawUrl !== 'string' ||
    rawUrl.length > MAX_MAILTO_LENGTH ||
    UNSAFE_CHARS.test(rawUrl)
  ) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return null
  }
  if (
    parsed.protocol !== 'mailto:' ||
    parsed.host !== '' ||
    parsed.hash !== '' ||
    !SAFE_RECIPIENT.test(parsed.pathname)
  ) {
    return null
  }
  for (const key of parsed.searchParams.keys()) {
    const name = key.toLowerCase()
    if (name !== 'subject' && name !== 'body') {
      return null
    }
  }
  return parsed.toString()
}
