import { expect, it } from 'vitest'
import { isTransientReviewHeadFetchError } from './fetch-error-classification'

it('keeps cached review heads for connect failures but surfaces auth failures', () => {
  const transport = [
    "fatal: unable to access 'https://example.org/team/repo.git/': Failed to connect to example.org port 443 after 12 ms: Couldn't connect to server",
    "fatal: unable to access 'https://example.org/team/repo.git/': Failed to connect to example.org port 443 after 12 ms: Could not connect to server",
    'ssh: connect to host example.org port 22: No route to host\nfatal: Could not read from remote repository.'
  ]
  const transient = transport.map((message) => isTransientReviewHeadFetchError(new Error(message)))
  expect(transient).toEqual([true, true, true])
  expect(
    isTransientReviewHeadFetchError(
      new Error("fatal: Authentication failed for 'https://example.org/team/repo.git/'")
    )
  ).toBe(false)
})
