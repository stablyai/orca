const SVG_DOCUMENT = /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i
const MAX_SVG_SOURCE = 131_072

function base64(bytes: Uint8Array): string {
  let binary = ''
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  }
  return btoa(binary)
}

/** An `<img>` never runs an SVG's scripts or loads what it links; without the namespace it draws
 *  nothing, so one is added where the document left it out. */
export function modPaneSvgDataUrl(source: string): string | null {
  if (source.length > MAX_SVG_SOURCE || !SVG_DOCUMENT.test(source)) {
    return null
  }
  const svgStart = source.search(/<svg[\s>]/i)
  const openTagEnd = source.indexOf('>', svgStart)
  const openTag = source.slice(svgStart, openTagEnd)
  const document = /\sxmlns\s*=/.test(openTag)
    ? source
    : `${source.slice(0, svgStart + 4)} xmlns="http://www.w3.org/2000/svg"${source.slice(svgStart + 4)}`
  return `data:image/svg+xml;base64,${base64(new TextEncoder().encode(document))}`
}

const MAX_PNG_BASE64 = 2_800_000
const PNG_BASE64 = /^iVBORw0KGgo[\w+/]*={0,2}$/

/** An `Image`'s own PNG bytes; a file or memory it names is for a terminal to read, never Orca. */
export function modPanePngDataUrl(source: unknown): string | null {
  const png = typeof source === 'object' && source !== null && 'png' in source ? source.png : null
  return typeof png === 'string' && png.length <= MAX_PNG_BASE64 && PNG_BASE64.test(png)
    ? `data:image/png;base64,${png}`
    : null
}
