import { registerCustomLanguage } from '@pierre/diffs'
import json from '@pierre/highlights/langs/json'
import { expect, it, vi } from 'vitest'
import { loadInlineDiffHighlighter } from './load-inline-diff-highlighter'

vi.mock('@pierre/diffs/worker/worker.js?worker', () => ({ default: class {} }))

it('fails only the file whose language did not load, and a retry loads it', async () => {
  let offline = true
  registerCustomLanguage(
    'flaky',
    async () => {
      if (offline) {
        throw new Error('offline')
      }
      return { default: { ...json, name: 'Flaky', aliases: { flaky: 0 } } }
    },
    ['flaky'],
    'highlights'
  )

  const loadAll = () => Promise.all(['a.ts', 'b.flaky', 'c.go'].map(loadInlineDiffHighlighter))
  expect(await loadAll()).toEqual([true, false, true])

  offline = false
  expect(await loadAll()).toEqual([true, true, true])
})
