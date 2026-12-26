import { expect, it } from 'vitest'
import {
  toRuntimeWorktreeSelector,
  worktreeIdFromRuntimeSelector
} from './runtime-worktree-selector'

it('round-trips the final space in a checkout id without aliasing its sibling', () => {
  const id = '01234567-89ab-cdef-0123-456789abcdef::/repos/foo '
  const selector = toRuntimeWorktreeSelector(id)
  expect(selector).toBe('id:01234567-89ab-cdef-0123-456789abcdef::/repos/foo ')
  expect(worktreeIdFromRuntimeSelector(selector)).toBe(id)
})
