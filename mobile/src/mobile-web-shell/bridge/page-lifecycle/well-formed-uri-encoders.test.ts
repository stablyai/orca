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

  it('matches native coercion for non-strings and still throws TypeError for Symbol', () => {
    const host = createEncoderHost()
    installWellFormedUriEncoders(host)

    expect(host.encodeURIComponent(undefined as never)).toBe('undefined')
    expect(host.encodeURIComponent(42)).toBe('42')
    expect(host.encodeURI(undefined as never)).toBe('undefined')
    expect(host.encodeURIComponent({ toString: () => 'foo\uD83Dbar' } as never)).toBe(
      'foo%EF%BF%BDbar'
    )
    expect(() => host.encodeURIComponent(Symbol('bad') as never)).toThrow(TypeError)
    expect(() => host.encodeURI(Symbol('bad') as never)).toThrow(TypeError)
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
