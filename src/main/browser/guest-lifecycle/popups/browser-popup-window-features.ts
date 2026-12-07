export type ParsedBrowserPopupWindowFeatures = {
  noopener: boolean
  noreferrer: boolean
  width?: number
  height?: number
  x?: number
  y?: number
}

const FEATURE_SEPARATORS = new Set([' ', '\t', '\n', '\r', '\f', ',', '='])

function parseLooseFeatureInt(raw: string): number {
  const match = /^[+-]?\d+/.exec(raw)
  if (!match) {
    return 0
  }
  const parsed = Number.parseInt(match[0], 10)
  return Number.isSafeInteger(parsed) ? parsed : 0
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

const sanitizeHeaderValue = (value: string): string => value.replace(/[\r\n]+/g, '')

/** Builds loadURL options so noopener GET/POST popups load without Chromium's guest CreateNewWindow path. */
export function buildPopupInitialLoadOptions(input: {
  referrer?: Electron.Referrer
  postBody?: Electron.PostBody | null
  suppressReferrer?: boolean
}): Electron.LoadURLOptions | undefined {
  const options: Electron.LoadURLOptions = {}
  if (!input.suppressReferrer && input.referrer?.url) {
    options.httpReferrer = input.referrer
  }
  if (input.postBody) {
    // Empty POST forms have data: [], which loadURL would downgrade to GET without a 0-byte rawData chunk.
    options.postData =
      input.postBody.data.length > 0
        ? input.postBody.data
        : [{ type: 'rawData', bytes: Buffer.alloc(0) }]
    const contentType = sanitizeHeaderValue(input.postBody.contentType)
    if (contentType) {
      const boundary = input.postBody.boundary
        ? sanitizeHeaderValue(input.postBody.boundary)
        : undefined
      options.extraHeaders = boundary
        ? `Content-Type: ${contentType}; boundary=${boundary}`
        : `Content-Type: ${contentType}`
    }
  }
  return options.httpReferrer || options.postData ? options : undefined
}
