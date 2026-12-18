import { describe, expect, it } from 'vitest'
import { installWellFormedUriEncoders } from './well-formed-uri-encoders'

function createEncoderHost() {
  const host: {
    encodeURIComponent: typeof encodeURIComponent
    encodeURI: typeof encodeURI
  } = {
    encodeURIComponent: globalThis.encodeURIComponent,
    encodeURI: globalThis.encodeURI
  }
  Object.defineProperty(host, 'encodeURIComponent', {
    value: globalThis.encodeURIComponent,
    writable: true,
    enumerable: false,
    configurable: true
  })
  Object.defineProperty(host, 'encodeURI', {
    value: globalThis.encodeURI,
    writable: true,
    enumerable: false,
    configurable: true
  })
  return host
}

describe('installWellFormedUriEncoders', () => {
  it('encodes well-formed emoji identically and replaces lone surrogates with U+FFFD', () => {
    const host = createEncoderHost()
    installWellFormedUriEncoders(host)

    const intact = '/Users/me/Code Projects/ 🟢 👨‍👩‍👧‍👦 HQ'
    expect(host.encodeURIComponent(intact)).toBe(encodeURIComponent(intact))
    expect(host.encodeURI(`https://example.com${intact}`)).toBe(
      encodeURI(`https://example.com${intact}`)
    )

    for (const malformed of [
      '\uD83D',
      '\uDFE2',
      '\uD83Dstart',
      '\uDFE2start',
      'mid\uD83Ddle',
      'mid\uDFE2dle',
      'end\uD83D',
      'end\uDFE2',
      '🟢\uD83D'
    ]) {
      const expected = malformed.replace(/[\uD800-\uDFFF]/gu, '\uFFFD')
      expect(host.encodeURIComponent(malformed)).toBe(encodeURIComponent(expected))
      expect(host.encodeURI(`https://example.com/${malformed}`)).toBe(
        encodeURI(`https://example.com/${expected}`)
      )
    }
  })

  it('matches native coercion once for non-strings and still throws TypeError for Symbol', () => {
    const host = createEncoderHost()
    installWellFormedUriEncoders(host)
    const callRaw = (fn: (value: string) => string, value: unknown): string =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: testing runtime JS coercion of non-string inputs and Symbol TypeError passthrough.
      fn(value as string)

    expect(callRaw(host.encodeURIComponent, undefined)).toBe('undefined')
    expect(host.encodeURIComponent(42)).toBe('42')
    expect(callRaw(host.encodeURI, undefined)).toBe('undefined')
    let calls = 0
    const stateful = {
      toString: () => {
        calls += 1
        return calls === 1 ? 'foo\uD83Dbar' : 'other'
      }
    }
    expect(callRaw(host.encodeURIComponent, stateful)).toBe('foo%EF%BF%BDbar')
    expect(calls).toBe(1)
    expect(() => callRaw(host.encodeURIComponent, Symbol('bad'))).toThrow(TypeError)
    expect(() => callRaw(host.encodeURI, Symbol('bad'))).toThrow(TypeError)
  })

  it('preserves function metadata, descriptor attributes, and installs idempotently', () => {
    const host = createEncoderHost()
    installWellFormedUriEncoders(host)

    const firstComponent = host.encodeURIComponent
    const firstUri = host.encodeURI
    expect(firstComponent.name).toBe('encodeURIComponent')
    expect(firstComponent.length).toBe(1)
    expect(firstUri.name).toBe('encodeURI')
    expect(firstUri.length).toBe(1)

    expect(Object.getOwnPropertyDescriptor(host, 'encodeURIComponent')).toMatchObject({
      writable: true,
      enumerable: false,
      configurable: true
    })
    expect(Object.getOwnPropertyDescriptor(host, 'encodeURI')).toMatchObject({
      writable: true,
      enumerable: false,
      configurable: true
    })

    installWellFormedUriEncoders(host)
    expect(host.encodeURIComponent).toBe(firstComponent)
    expect(host.encodeURI).toBe(firstUri)
  })
})
