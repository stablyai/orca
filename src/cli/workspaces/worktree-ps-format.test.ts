import { expect, it } from 'vitest'
import { oneLine } from './worktree-ps-format'

it('does not split an emoji at the 240-code-unit cut', () => {
  const a238 = 'a'.repeat(238)
  expect(oneLine(`${a238}😀tail`)).toBe(`${a238}…`)
})
