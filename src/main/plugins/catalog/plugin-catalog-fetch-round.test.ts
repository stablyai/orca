import { describe, expect, it } from 'vitest'
import { selectCatalogFetchRound } from './plugin-catalog-fetch-round'

const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const C = 'c'.repeat(40)
const D = 'd'.repeat(40)

describe('selectCatalogFetchRound', () => {
  it('fetches new blobs in request order up to the cap and leaves the rest waiting', () => {
    const requests = new Map([
      ['assets/one.png', 100],
      ['assets/gone.png', 200],
      ['assets/loaded.png', 250],
      ['assets/two.png', 300],
      ['assets/three.png', 400],
      ['assets/also-gone.png', 500]
    ])
    const objects = new Map([
      ['assets/one.png', A],
      ['assets/loaded.png', D],
      ['assets/two.png', B],
      ['assets/three.png', C]
    ])

    const round = selectCatalogFetchRound(requests, objects, new Set(['assets/loaded.png']), 2)

    expect(round.objects).toEqual([A, B])
    expect(round.waiting).toEqual([{ path: 'assets/three.png', object: C, maxBytes: 400 }])
    expect([...round.ready]).toEqual([
      ['assets/one.png', 100],
      ['assets/gone.png', 200],
      ['assets/loaded.png', 250],
      ['assets/two.png', 300],
      ['assets/also-gone.png', 500]
    ])
  })

  it('counts a blob shared by several paths once', () => {
    const requests = new Map([
      ['assets/icon.png', 100],
      ['assets/icon-copy.png', 100],
      ['assets/cover.png', 200]
    ])
    const objects = new Map([
      ['assets/icon.png', A],
      ['assets/icon-copy.png', A],
      ['assets/cover.png', B]
    ])

    const round = selectCatalogFetchRound(requests, objects, new Set(), 1)

    expect(round.objects).toEqual([A])
    expect(round.waiting).toEqual([{ path: 'assets/cover.png', object: B, maxBytes: 200 }])
    expect([...round.ready.keys()]).toEqual(['assets/icon.png', 'assets/icon-copy.png'])
  })
})
