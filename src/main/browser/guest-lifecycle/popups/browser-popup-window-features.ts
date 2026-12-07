export type ParsedBrowserPopupWindowFeatures = {
  noopener: boolean
  noreferrer: boolean
  width?: number
  height?: number
  x?: number
  y?: number
}

const SEP = /[ \t\n\r\f,=]/

/** Matches Blink's ParseWindowFeatures tokenizer for noopener/noreferrer and window geometry. */
export function parseBrowserPopupWindowFeatures(
  featureString: string | undefined
): ParsedBrowserPopupWindowFeatures {
  const out: ParsedBrowserPopupWindowFeatures = { noopener: false, noreferrer: false }
  const buf = featureString?.toLowerCase() ?? ''
  const scan = (i: number, match: (ch: string) => boolean): number => {
    while (i < buf.length && match(buf[i])) {
      i += 1
    }
    return i
  }
  for (let i = 0; i < buf.length;) {
    const kb = scan(i, (c) => SEP.test(c))
    const ke = scan(kb, (c) => !SEP.test(c))
    i = scan(ke, (c) => c !== '=' && c !== ',' && SEP.test(c))
    let vb = i
    if (i < buf.length && SEP.test(buf[i])) {
      vb = scan(i, (c) => c !== ',' && SEP.test(c))
      i = scan(vb, (c) => !SEP.test(c))
    }
    if (kb === ke) {
      continue
    }
    const [k, raw] = [buf.slice(kb, ke), buf.slice(vb, i)]
    const n = Number.parseInt(/^[+-]?\d+/.exec(raw)?.[0] ?? '0', 10)
    const v =
      raw === '' || raw === 'yes' || raw === 'true'
        ? 1
        : n >= -2_147_483_648 && n <= 2_147_483_647
          ? n
          : 0
    if (k === 'noopener' || k === 'noreferrer') {
      out[k] = v !== 0
    } else if ((k === 'width' || k === 'innerwidth') && v > 0) {
      out.width = v
    } else if ((k === 'height' || k === 'innerheight') && v > 0) {
      out.height = v
    } else if (k === 'left' || k === 'screenx') {
      out.x = v
    } else if (k === 'top' || k === 'screeny') {
      out.y = v
    }
  }
  return { ...out, noopener: out.noopener || out.noreferrer }
}
