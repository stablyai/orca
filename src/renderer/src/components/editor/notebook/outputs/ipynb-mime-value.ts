import type { IpynbOutputItem } from '../document/ipynb-parse'

/** A mime bundle value as text; nbformat joins multiline strings with no separator. */
export function ipynbMimeValueText(value: unknown): string {
  if (Array.isArray(value)) {
    // Why: notebook JSON is untrusted; String() throws on an item like {"toString":null}.
    return value.map((item) => (typeof item === 'string' ? item : '')).join('')
  }
  if (typeof value === 'string') {
    return value
  }
  if (value === undefined || value === null) {
    return ''
  }
  return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value)
}

/** nbformat stores SVG as text and other images as base64. */
export function ipynbImageDataUri(item: IpynbOutputItem): string | undefined {
  if (item.mime !== 'image/svg+xml') {
    // Why: nbformat may wrap the base64 payload across lines.
    const base64 = ipynbMimeValueText(item.value).replace(/\s/g, '')
    return base64 ? `data:${item.mime};base64,${base64}` : undefined
  }
  const svg = ipynbMimeValueText(item.value)
  return svg.trim() ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : undefined
}
