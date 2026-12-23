import { describe, expect, it } from 'vitest'
import { createRevealGenerations } from './file-explorer-reveal-generations'

describe('reveal generations', () => {
  it('keeps a scroll through its own request clear but not through a new tree or request', () => {
    const gens = createRevealGenerations()
    const scroll = gens.scrollToken()
    const expand = gens.expandToken()

    gens.onRequestChange(null)
    expect(gens.isScrollCurrent(scroll)).toBe(true)
    expect(gens.isExpandCurrent(expand)).toBe(false)

    gens.onContextChange()
    expect(gens.isScrollCurrent(scroll)).toBe(false)

    const next = gens.scrollToken()
    gens.onRequestChange({ filePath: '/r/b.ts' })
    expect(gens.isScrollCurrent(next)).toBe(false)
  })
})
