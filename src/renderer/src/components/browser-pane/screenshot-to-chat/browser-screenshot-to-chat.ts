/** Page context a sidebar screenshot carries into the chat composer. */
export type BrowserScreenshotPageContext = {
  url: string
  title: string
}

/** The page a sidebar screenshot was taken from, from the tab record and its live URL. */
export function browserScreenshotPageContext(input: {
  url: string
  title?: string | null
}): BrowserScreenshotPageContext {
  const url = input.url.trim()
  const title = input.title?.trim() ?? ''
  return { url, title: title && title !== url ? title : '' }
}

/** Plain prefix line naming where the screenshot came from. */
export function formatBrowserScreenshotMarkdown(
  context: BrowserScreenshotPageContext | null
): string {
  if (!context) {
    return ''
  }
  const lines: string[] = []
  if (context.title) {
    lines.push(context.title)
  }
  if (context.url) {
    lines.push(context.url)
  }
  if (lines.length === 0) {
    return ''
  }
  return `Screenshot of ${lines.join(' — ')}`
}

/** PNG bytes of a captured viewport, read back from its data URL. */
export function screenshotDataUrlToPngBytes(dataUrl: string): Uint8Array<ArrayBuffer> | null {
  const prefix = 'data:image/png;base64,'
  if (!dataUrl.startsWith(prefix)) {
    return null
  }
  try {
    const binary = atob(dataUrl.slice(prefix.length))
    const bytes = new Uint8Array(new ArrayBuffer(binary.length))
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    return bytes
  } catch {
    return null
  }
}

/** A file name the composer's chat store keeps, so the chip reads as the screenshot it was. */
export function browserScreenshotFileName(context: BrowserScreenshotPageContext | null): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const host = hostnameOf(context?.url ?? '')
  if (host) {
    return `${host}-screenshot-${stamp}.png`
  }
  const slug = (context?.title || context?.url || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return `${slug || 'sidebar'}-screenshot-${stamp}.png`
}

function hostnameOf(url: string): string | null {
  if (!url) {
    return null
  }
  try {
    return new URL(url).hostname.replace(/[^a-z0-9.-]/gi, '-') || null
  } catch {
    return null
  }
}
