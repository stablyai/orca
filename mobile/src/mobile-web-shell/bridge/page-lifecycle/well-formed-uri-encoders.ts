import { replaceLoneSurrogates } from '../../../../../src/shared/text/well-formed-uri-component'

type UriEncoderName = 'encodeURIComponent' | 'encodeURI'
type UriEncoderTarget = {
  encodeURIComponent?: typeof encodeURIComponent
  encodeURI?: typeof encodeURI
}
type AnyUriEncoder = typeof encodeURIComponent | typeof encodeURI

const URI_ENCODER_NAMES: readonly UriEncoderName[] = ['encodeURIComponent', 'encodeURI']
const guardedEncoders = new WeakSet<AnyUriEncoder>()

function wrapUriEncoder(
  nativeEncode: AnyUriEncoder,
  name: UriEncoderName
): (value: string | number | boolean) => string {
  // Computed method preserves `.name`, `.length === 1`, and non-constructibility without Object.hasOwn or lookbehinds.
  const guarded = {
    [name](value: string | number | boolean): string {
      // Template coercion matches ECMAScript ToString once (preserving Symbol TypeError and avoiding double toString).
      const text = typeof value === 'string' ? value : `${value}`
      try {
        return nativeEncode(text)
      } catch (error) {
        if (error instanceof URIError) {
          // Why: scan only after URIError so well-formed strings stay on the native fast path.
          return nativeEncode(replaceLoneSurrogates(text))
        }
        throw error
      }
    }
  }[name]
  guardedEncoders.add(guarded)
  return guarded
}

/**
 * Guard global URI encoders at mobile-web boot so lone UTF-16 surrogates encode as
 * U+FFFD instead of throwing a fatal page-fault URIError.
 */
export function installWellFormedUriEncoders(target: UriEncoderTarget = globalThis): void {
  for (const name of URI_ENCODER_NAMES) {
    const current = target[name]
    if (typeof current !== 'function' || guardedEncoders.has(current)) {
      continue
    }
    Object.defineProperty(target, name, {
      value: wrapUriEncoder(current, name),
      writable: true,
      configurable: true
    })
  }
}
