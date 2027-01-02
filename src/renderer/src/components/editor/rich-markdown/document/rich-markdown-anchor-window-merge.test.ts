import { expect, it } from 'vitest'
import { mergeLargeHunkWithAnchors } from '#shared/markdown/rich-markdown-source/rich-markdown-anchor-window-merge'
import type { BaseEdit } from '#shared/markdown/rich-markdown-source/rich-markdown-edit-merge'
import { mergeWords3Way } from '#shared/markdown/rich-markdown-source/rich-markdown-three-way-merge'

type Edit = BaseEdit<string>

function applyEdits(base: string, edits: Edit[], offset = 0): string {
  let out = ''
  let pos = 0
  for (const edit of edits) {
    out += base.slice(pos, edit.start - offset) + edit.replacement
    pos = edit.end - offset
  }
  return out + base.slice(pos)
}

// Texts here stay under the size that sends mergeWords3Way back into the anchored merge.
function mergeDirect(base: string, ours: string, theirs: string): string | null {
  return mergeWords3Way(base, ours, theirs, { steps: Infinity, isShared: false })
}

function mergeAnchored(base: string, ours: string, theirsEdits: Edit[]): string | null {
  return mergeLargeHunkWithAnchors(base, ours, theirsEdits, applyEdits, mergeDirect)
}

function createRandom(seed: number): (limit: number) => number {
  let state = seed
  return (limit) => {
    state = (state * 48271) % 2147483647
    return state % limit
  }
}

it('applies an edit that the previous window spans, without repeating the tail', () => {
  const row = '| state | open | '
  const lead = `${'filler '.repeat(150)}intro words that lead in `
  const tail = `shared anchor after the edit ${row}the end`
  const text = (first: string, second: string): string =>
    `${lead}${first} ${'alpha '.repeat(30)}${row}${second} ${tail}`

  const merged = mergeWords3Way(
    text('OLD0', 'OLD1'),
    `${lead}OLD0 rewritten ${tail}`,
    text('NEW0', 'NEW1'),
    { steps: Infinity, isShared: false }
  )

  expect(merged).toBe(`${lead}NEW0 rewritten | NEW1 ${tail}`)
})

it('never merges repeated text differently from the direct merge', () => {
  let anchoredMerges = 0
  for (let seed = 1; seed <= 400; seed += 1) {
    const random = createRandom(seed * 7919)
    const words: string[] = []
    while (words.join('').length < 700) {
      const row = random(8)
      const unique = Array.from({ length: 4 }, () => `u${random(1_000_000)} `)
      words.push(...(random(2) ? unique : ['| ', 'task ', `${row} `, '| ', 'open ', '|\n']))
    }
    const base = words.join('')
    const ours: Edit[] = []
    const theirs: Edit[] = []
    let word = 2 + random(8)
    while (word < words.length - 2) {
      const isOurs = random(2) === 0
      const length = 1 + random(isOurs && random(2) ? 45 : 2)
      const start = words.slice(0, word).join('').length
      const end = start + words.slice(word, word + length).join('').length
      const replacement = `${isOurs ? 'O' : 'T'}${word} `
      ;(isOurs ? ours : theirs).push({ start, end, replacement })
      word += length + 2 + random(25)
    }
    const expected = applyEdits(
      base,
      [...ours, ...theirs].sort((a, b) => a.start - b.start)
    )
    const oursText = applyEdits(base, ours)
    const anchored = mergeAnchored(base, oursText, theirs)
    // The word diff itself can misalign repeated rows; only hunks it merges right are comparable.
    if (anchored !== null && mergeDirect(base, oursText, applyEdits(base, theirs)) === expected) {
      anchoredMerges += 1
      expect(anchored, `seed ${seed}`).toBe(expected)
    }
  }
  expect(anchoredMerges).toBeGreaterThan(100)
})
