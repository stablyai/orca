export type ParsedBrowserPopupWindowFeatures = {
  noopener: boolean
  noreferrer: boolean
  width?: number
  height?: number
  x?: number
  y?: number
}

const FEATURE_SEPARATORS = new Set([' ', '\t', '\n', '\r', '\f', ',', '='])

const INT32_MIN = -2_147_483_648
const INT32_MAX = 2_147_483_647

function parseLooseFeatureInt(raw: string): number {
  const match = /^[+-]?\d+/.exec(raw)
  if (!match) {
    return 0
  }
  const parsed = Number.parseInt(match[0], 10)
  return parsed >= INT32_MIN && parsed <= INT32_MAX ? parsed : 0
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
  const length = buffer.length
  for (let i = 0; i < length;) {
    while (i < length && FEATURE_SEPARATORS.has(buffer[i])) {
      i += 1
    }
    const keyBegin = i
    while (i < length && !FEATURE_SEPARATORS.has(buffer[i])) {
      i += 1
    }
    const keyEnd = i

    while (
      i < length &&
      buffer[i] !== '=' &&
      buffer[i] !== ',' &&
      FEATURE_SEPARATORS.has(buffer[i])
    ) {
      i += 1
    }

    let valueBegin = i
    let valueEnd = i
    if (i < length && FEATURE_SEPARATORS.has(buffer[i])) {
      while (i < length && FEATURE_SEPARATORS.has(buffer[i]) && buffer[i] !== ',') {
        i += 1
      }
      valueBegin = i
      while (i < length && !FEATURE_SEPARATORS.has(buffer[i])) {
        i += 1
      }
      valueEnd = i
    }
    if (keyBegin === keyEnd) {
      continue
    }

    const key = buffer.slice(keyBegin, keyEnd)
    const rawValue = buffer.slice(valueBegin, valueEnd)
    const value =
      rawValue === '' || rawValue === 'yes' || rawValue === 'true'
        ? 1
        : parseLooseFeatureInt(rawValue)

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
