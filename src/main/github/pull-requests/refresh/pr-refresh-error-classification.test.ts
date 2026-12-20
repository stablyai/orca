import { expect, it } from 'vitest'
import { classifyPRRefreshError } from './pr-refresh-error-classification'

it("classifies a POSIX sh's missing gh as gh unavailable", () => {
  expect(classifyPRRefreshError(new Error('sh: 1: gh: not found'))).toBe('gh_unavailable')
})
