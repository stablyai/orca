export type ParsedBrowserPopupWindowFeatures = {
  noopener: boolean
  noreferrer: boolean
  width?: number
  height?: number
  x?: number
  y?: number
}

const SEP = /[ \t\n\r\f,=]/

const parseLooseInt = (raw: string): number => {
  const m = /^[+-]?\d+/.exec(raw)
  const n = m ? Number.parseInt(m[0], 10) : 0
  return n >= -2_147_483_648 && n <= 2_147_483_647 ? n : 0
}

/** Matches Blink's ParseWindowFeatures tokenizer for noopener/noreferrer and window geometry. */
export function parseBrowserPopupWindowFeatures(
  featureString: string | undefined
): ParsedBrowserPopupWindowFeatures {
  const result: ParsedBrowserPopupWindowFeatures = { noopener: false, noreferrer: false }
  if (!featureString) {
    return result
  }
  const buf = featureString.toLowerCase()
  const scan = (i: number, match: (ch: string) => boolean): number => {
    while (i < buf.length && match(buf[i])) {
      i += 1
    }
    return i
  }
  for (let i = 0; i < buf.length;) {
    const keyBegin = scan(i, (ch) => SEP.test(ch))
    const keyEnd = scan(keyBegin, (ch) => !SEP.test(ch))
    i = scan(keyEnd, (ch) => ch !== '=' && ch !== ',' && SEP.test(ch))
    let valBegin = i
    if (i < buf.length && SEP.test(buf[i])) {
      valBegin = scan(i, (ch) => ch !== ',' && SEP.test(ch))
      i = scan(valBegin, (ch) => !SEP.test(ch))
    }
    if (keyBegin === keyEnd) {
      continue
    }
    const key = buf.slice(keyBegin, keyEnd)
    const raw = buf.slice(valBegin, i)
    const val = raw === '' || raw === 'yes' || raw === 'true' ? 1 : parseLooseInt(raw)
    if (key === 'noopener') {
      result.noopener = val !== 0
    } else if (key === 'noreferrer') {
      result.noreferrer = val !== 0
    } else if ((key === 'width' || key === 'innerwidth') && val > 0) {
      result.width = val
    } else if ((key === 'height' || key === 'innerheight') && val > 0) {
      result.height = val
    } else if (key === 'left' || key === 'screenx') {
      result.x = val
    } else if (key === 'top' || key === 'screeny') {
      result.y = val
    }
  }
  if (result.noreferrer) {
    result.noopener = true
  }
  return result
}
