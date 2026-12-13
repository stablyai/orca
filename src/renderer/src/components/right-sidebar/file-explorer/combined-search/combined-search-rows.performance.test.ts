// Perf contract for #57195: after Show all, an arrow press finds the highlighted row through a key
// index that the row model builds lazily, once, instead of building every row key from the top.
// Name row keys read the match path, so path reads count key builds.
import { describe, expect, it } from 'vitest'
import {
  createCombinedSearchRows,
  moveActiveCombinedSearchIndex,
  resolveActiveCombinedSearchIndex
} from './combined-search-rows'

const NAME_COUNT = 2000
const ARROW_PRESSES = 1500

describe('combined search keyboard after Show all', () => {
  it('builds the key index on the first lookup only, then one key per arrow press', () => {
    let pathReads = 0
    const matches = Array.from({ length: NAME_COUNT }, (_, index) => {
      const relativePath = `src/cart/cart${index}.ts`
      return {
        get relativePath() {
          pathReads += 1
          return relativePath
        },
        name: `cart${index}.ts`,
        dir: 'src/cart',
        ranges: []
      }
    })
    const model = createCombinedSearchRows({
      names: { total: NAME_COUNT, matches },
      textResult: null,
      textRows: [],
      textPending: false
    })
    expect(pathReads).toBe(0)

    // Row 0 is the Files heading, so the first name sits at row 1.
    expect(resolveActiveCombinedSearchIndex(model, 'name:src/cart/cart0.ts')).toBe(1)
    expect(pathReads).toBe(2000)

    let active = 1
    for (let press = 0; press < ARROW_PRESSES; press += 1) {
      const next = moveActiveCombinedSearchIndex(model, active, 1)
      active = resolveActiveCombinedSearchIndex(model, model.getKey(next))
    }
    expect(active).toBe(ARROW_PRESSES + 1)
    // 2000 index entries plus one remembered key per press: 2000 + 1500.
    expect(pathReads).toBe(3500)
  })
})
