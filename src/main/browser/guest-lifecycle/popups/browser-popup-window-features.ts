export type ParsedBrowserPopupWindowFeatures = { noopener: boolean; noreferrer: boolean } & Partial<
  Record<'width' | 'height' | 'x' | 'y', number>
>

const FEATURE_RE = /([^ \t\n\r\f,=]+)(?:[ \t\n\r\f]*=[ \t\n\r\f=]*([^ \t\n\r\f,=]*))?/g
const NON_POPUP_FEATURE_KEYS: ReadonlySet<string> = new Set([
  'noopener',
  'noreferrer',
  'attributionsrc'
])

function parseFeatureValue(val: string): number {
  const n = Number.parseInt(/^[+-]?\d+/.exec(val)?.[0] ?? '0', 10)
  const i32 = n >= -2147483648 && n <= 2147483647 ? n : 0
  return !val || val === 'yes' || val === 'true' ? 1 : i32
}

/** Matches Blink's ParseWindowFeatures tokenizer for noopener/noreferrer and window geometry. */
export function parseBrowserPopupWindowFeatures(raw?: string): ParsedBrowserPopupWindowFeatures {
  const out: ParsedBrowserPopupWindowFeatures = { noopener: false, noreferrer: false }
  for (const [, k, val = ''] of (raw?.toLowerCase() ?? '').matchAll(FEATURE_RE)) {
    const v = parseFeatureValue(val)
    if (k === 'noopener' || k === 'noreferrer') {
      out[k] = v !== 0
    } else if (k === 'left' || k === 'screenx' || k === 'top' || k === 'screeny') {
      out[k === 'left' || k === 'screenx' ? 'x' : 'y'] = v
    } else if (v > 0 && /^(?:inner)?(width|height)$/.test(k)) {
      out[k.endsWith('width') ? 'width' : 'height'] = v
    }
  }
  return { ...out, noopener: out.noopener || out.noreferrer }
}

/** Matches HTML "check if a popup is requested" plus explicit window geometry. */
export function hasExplicitBrowserPopupWindowFeatures(raw?: string): boolean {
  let hasPopupFeature = false
  let popupFlag: boolean | undefined
  let hasGeometry = false
  let location = false
  let toolbar = false
  let menubar = false
  let resizable = true
  let scrollbars = false
  let status = false
  for (const [, k, val = ''] of (raw?.toLowerCase() ?? '').matchAll(FEATURE_RE)) {
    if (NON_POPUP_FEATURE_KEYS.has(k)) {
      continue
    }
    hasPopupFeature = true
    const v = parseFeatureValue(val)
    const enabled = v !== 0
    if (k === 'popup') {
      popupFlag = enabled
    } else if (k === 'location') {
      location = enabled
    } else if (k === 'toolbar') {
      toolbar = enabled
    } else if (k === 'menubar') {
      menubar = enabled
    } else if (k === 'resizable') {
      resizable = enabled
    } else if (k === 'scrollbars') {
      scrollbars = enabled
    } else if (k === 'status') {
      status = enabled
    } else if (
      k === 'left' ||
      k === 'screenx' ||
      k === 'top' ||
      k === 'screeny' ||
      (v > 0 && /^(?:inner)?(width|height)$/.test(k))
    ) {
      hasGeometry = true
    }
  }
  if (!hasPopupFeature) {
    return false
  }
  if (popupFlag !== undefined) {
    return popupFlag
  }
  if (hasGeometry) {
    return true
  }
  return (!location && !toolbar) || !menubar || !resizable || !scrollbars || !status
}
