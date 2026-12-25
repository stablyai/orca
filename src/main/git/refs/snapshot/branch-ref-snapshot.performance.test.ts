import { expect, it } from 'vitest'
import {
  createBranchRefPageCollector,
  indexBranchRefs,
  parseBranchRef,
  projectBranchRefs,
  type BranchRef
} from './branch-ref-snapshot-data'

// #81605 promoted old exact matches by scanning every ref on each keystroke.
it('fills a warm page without traversing the tail for an exact remote alias', () => {
  const refs = Array.from({ length: 20000 }, (_, i) =>
    parseBranchRef(`refs/remotes/origin/${i === 19999 ? 'release' : `release-${i}`}\0abc`)!
  )
  let visits = 0
  function* read(): Generator<BranchRef> {
    for (const ref of refs) {
      visits++
      yield ref
    }
  }
  const page = projectBranchRefs(
    read(),
    ['origin'],
    'release',
    51,
    true,
    indexBranchRefs(refs, ['origin'])
  )
  expect(page[0]?.refName).toBe('refs/remotes/origin/release')
  expect(page).toHaveLength(51)
  expect(visits).toBe(50)
})

// #81605 also disabled early termination when a snapshot could not be retained.
it('signals completion of the streaming prefix page before the exact lookup', () => {
  const collect = createBranchRefPageCollector([], ['origin'], 'rel', 51, true)
  let visits = 0
  for (let i = 0; i < 20000; i++) {
    visits++
    if (collect(parseBranchRef(`refs/remotes/origin/release-${i}\0abc`)!)) {
      break
    }
  }
  expect(visits).toBe(51)
})
