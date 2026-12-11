import { expect, it, vi } from 'vitest'
import { printLinearListWarnings } from './linear-format'

it('says 1 Linear issue when a limited list shows one', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  printLinearListWarnings({
    issues: [],
    meta: {
      filter: 'all',
      limit: 1,
      returned: 1,
      hasMore: true,
      partial: false,
      workspaceErrors: []
    }
  })
  expect(error).toHaveBeenCalledWith('warning: showing first 1 Linear issue')
  error.mockRestore()
})
