import { expect, it } from 'vitest'
import { checkRunDetailsReadError } from './check-run-details-read-error'

it('preserves the GitLab job log permission error during a check details read', () => {
  const permissionError = new Error(
    "You don't have permission to read this job's log. Check your GitLab token scopes."
  )

  expect(checkRunDetailsReadError(permissionError)).toBe(permissionError)
})
