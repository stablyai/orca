export type ParsedBrowserPopupWindowFeatures = { noopener: boolean; noreferrer: boolean } & Partial<
  Record<'width' | 'height' | 'x' | 'y', number>
>

const FEATURE_RE = /([^ \t\n\r\f,=]+)(?:[ \t\n\r\f]*=[ \t\n\r\f=]*([^ \t\n\r\f,=]*))?/g

/** Matches Blink's ParseWindowFeatures tokenizer for noopener/noreferrer and window geometry. */
export function parseBrowserPopupWindowFeatures(
  featureString: string | undefined
): ParsedBrowserPopupWindowFeatures {
  const out: ParsedBrowserPopupWindowFeatures = { noopener: false, noreferrer: false }
  const buf = featureString?.toLowerCase() ?? ''
  for (const [, k, raw = ''] of buf.matchAll(FEATURE_RE)) {
    const n = Number.parseInt(/^[+-]?\d+/.exec(raw)?.[0] ?? '0', 10)
    const v =
      raw === '' || raw === 'yes' || raw === 'true'
        ? 1
        : n >= -2147483648 && n <= 2147483647
          ? n
          : 0
    if (k === 'noopener' || k === 'noreferrer') {
      out[k] = v !== 0
    } else if (k === 'left' || k === 'screenx' || k === 'top' || k === 'screeny') {
      out[k === 'left' || k === 'screenx' ? 'x' : 'y'] = v
    } else if (v > 0 && (k === 'width' || k === 'innerwidth')) {
      out.width = v
    } else if (v > 0 && (k === 'height' || k === 'innerheight')) {
      out.height = v
    }
  }
  return { ...out, noopener: out.noopener || out.noreferrer }
}
