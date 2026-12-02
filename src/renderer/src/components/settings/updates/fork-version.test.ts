import { describe, expect, it } from 'vitest'
import { parseForkVersion } from './fork-version'

describe('parseForkVersion', () => {
  it('splits a Gent fork build version into Gent build time and upstream Orca base', () => {
    expect(parseForkVersion('1.4.287-fork.202612021106')).toEqual({
      orcaVersion: '1.4.287',
      gentVersion: '2026-12-02 11:06 UTC',
      raw: '1.4.287-fork.202612021106'
    })
  })

  it('returns null for stock, dev, web, or missing versions', () => {
    expect(parseForkVersion(null)).toBeNull()
    expect(parseForkVersion('')).toBeNull()
    expect(parseForkVersion('1.4.287')).toBeNull()
    expect(parseForkVersion('1.4.287-hourly.202612021106')).toBeNull()
    expect(parseForkVersion('web')).toBeNull()
  })

  it('rejects impossible calendar timestamps', () => {
    expect(parseForkVersion('1.4.287-fork.202602301106')).toBeNull()
    expect(parseForkVersion('1.4.287-fork.202612022560')).toBeNull()
  })
})
