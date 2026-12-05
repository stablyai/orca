import { describe, expect, it } from 'vitest'
import { mergeSystemCa, type TlsCaApi } from './feishu-system-ca'

describe('mergeSystemCa', () => {
  it('merges default and system roots and de-duplicates them', () => {
    const api: TlsCaApi = {
      rootCertificates: ['bundled'],
      getCACertificates: (type) =>
        type === 'default' ? ['default-a', 'shared'] : ['system-b', 'shared']
    }

    expect(mergeSystemCa(api)).toEqual({
      ca: ['default-a', 'shared', 'system-b'],
      default: 2,
      system: 2,
      total: 3
    })
  })

  it('keeps the bundled roots when the system store is empty', () => {
    expect(
      mergeSystemCa({
        rootCertificates: ['bundled'],
        getCACertificates: (type) => (type === 'default' ? ['default-a'] : [])
      })
    ).toEqual({ ca: ['default-a'], default: 1, system: 0, total: 1 })
  })

  it('falls back to the bundled roots when the API is missing', () => {
    expect(mergeSystemCa({ rootCertificates: ['bundled'] })).toEqual({
      ca: ['bundled'],
      default: 1,
      system: 0,
      total: 1
    })
  })

  it('never throws when a getter fails or returns a non-list', () => {
    expect(
      mergeSystemCa({
        rootCertificates: ['bundled'],
        getCACertificates: (type) => {
          if (type === 'system') {
            throw new Error('system store unavailable')
          }
          return 'not-a-list'
        }
      })
    ).toEqual({ ca: ['bundled'], default: 1, system: 0, total: 1 })
  })

  it('ignores non-string entries without exposing certificate bodies', () => {
    const result = mergeSystemCa({
      rootCertificates: ['bundled', '', 7],
      getCACertificates: (type) => (type === 'system' ? ['system-a'] : [])
    })
    expect(result).toEqual({ ca: ['bundled', 'system-a'], default: 1, system: 1, total: 2 })
  })
})
