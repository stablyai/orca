const MAX_SVG_SOURCE = 131_072

/** Where the document's `<svg` starts, past its declaration and comments; -1 when it is no SVG. */
function svgRootStart(source: string): number {
  // SECURITY: one forward pass; a pattern over repeated comments can backtrack without end.
  const past = (end: number, width: number): number =>
    end === -1 ? -1 : end + width + source.slice(end + width).search(/\S|$/)
  let at = past(0, 0)
  if (/^<\?xml/i.test(source.slice(at, at + 5))) {
    at = past(source.indexOf('>', at), 1)
  }
  while (at !== -1 && source.startsWith('<!--', at)) {
    at = past(source.indexOf('-->', at + 4), 3)
  }
  return at !== -1 && /^<svg[\s>]/i.test(source.slice(at, at + 5)) ? at : -1
}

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
  const svgStart = source.length > MAX_SVG_SOURCE ? -1 : svgRootStart(source)
  if (svgStart === -1) {
    return null
  }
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
