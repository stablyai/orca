export type ParsedBrowserPopupWindowFeatures = {
  noopener: boolean
  noreferrer: boolean
  width?: number
  height?: number
  x?: number
  y?: number
}

const SEP = /[ \t\n\r\f,=]/

const parseLooseFeatureInt = (raw: string): number => {
  const match = /^[+-]?\d+/.exec(raw)
  const parsed = match ? Number.parseInt(match[0], 10) : 0
  return parsed >= -2_147_483_648 && parsed <= 2_147_483_647 ? parsed : 0
}

/** Matches Blink's ParseWindowFeatures tokenizer for noopener/noreferrer and window geometry. */
export function parseBrowserPopupWindowFeatures(
  featureString: string | undefined
): ParsedBrowserPopupWindowFeatures {
  const result: ParsedBrowserPopupWindowFeatures = { noopener: false, noreferrer: false }
  if (!featureString) {
    return result
  }
  const buffer = featureString.toLowerCase()
  const scan = (start: number, match: (ch: string) => boolean): number => {
    let idx = start
    while (idx < buffer.length && match(buffer[idx])) {
      idx += 1
    }
    return idx
  }
  for (let i = 0; i < buffer.length;) {
    const keyBegin = scan(i, (ch) => SEP.test(ch))
    const keyEnd = scan(keyBegin, (ch) => !SEP.test(ch))
    i = scan(keyEnd, (ch) => ch !== '=' && ch !== ',' && SEP.test(ch))
    let valueBegin = i
    let valueEnd = i
    if (i < buffer.length && SEP.test(buffer[i])) {
      valueBegin = scan(i, (ch) => ch !== ',' && SEP.test(ch))
      valueEnd = scan(valueBegin, (ch) => !SEP.test(ch))
      i = valueEnd
    }
    if (keyBegin === keyEnd) {
      continue
    }
    const key = buffer.slice(keyBegin, keyEnd)
    const raw = buffer.slice(valueBegin, valueEnd)
    const value = raw === '' || raw === 'yes' || raw === 'true' ? 1 : parseLooseFeatureInt(raw)
    if (key === 'noopener') {
      result.noopener = value !== 0
    } else if (key === 'noreferrer') {
      result.noreferrer = value !== 0
    } else if ((key === 'width' || key === 'innerwidth') && value > 0) {
      result.width = value
    } else if ((key === 'height' || key === 'innerheight') && value > 0) {
      result.height = value
    } else if (key === 'left' || key === 'screenx') {
      result.x = value
    } else if (key === 'top' || key === 'screeny') {
      result.y = value
    }
  }
  if (result.noreferrer) {
    result.noopener = true
  }
  return result
}
