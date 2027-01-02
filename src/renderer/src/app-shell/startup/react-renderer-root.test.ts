// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { getOrCreateRendererRoot } from './react-renderer-root'

// One such listener wakes the page for every round of every spinner, which no other test would notice.
it('keeps React from listening to animation rounds', () => {
  const add = vi.spyOn(EventTarget.prototype, 'addEventListener')
  getOrCreateRendererRoot(document.createElement('div'))
  const types = add.mock.calls.map(([type]) => type)
  expect(types).toContain('animationstart')
  expect(types).not.toContain('animationiteration')
})
