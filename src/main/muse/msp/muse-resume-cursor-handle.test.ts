import { expect, it } from 'vitest'
import { museResumeCursorHandle } from './muse-resume-cursor-handle'

it('omits an empty Muse view cursor while preserving a real cursor', () => {
  expect(museResumeCursorHandle('')).toEqual({})
  expect(museResumeCursorHandle('cursor-1')).toEqual({ resumeCursor: 'cursor-1' })
})
