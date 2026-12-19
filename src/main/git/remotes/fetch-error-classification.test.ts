import { expect, it } from 'vitest'
import { isTransientReviewHeadFetchError } from './fetch-error-classification'

it.each([
  "fatal: unable to access 'https://example.org/team/repo.git/': Failed to connect to example.org port 443 after 12 ms: Couldn't connect to server",
  'ssh: connect to host example.org port 22: No route to host\nfatal: Could not read from remote repository.'
])('allows a cached review head for a transport failure: %s', (message) => {
  expect(isTransientReviewHeadFetchError(new Error(message))).toBe(true)
})

it.each([
  "fatal: Authentication failed for 'https://example.org/team/repo.git/'",
  "fatal: unable to access 'https://example.org/team/repo.git/': The requested URL returned error: 403",
  "fatal: unable to access 'https://example.org/team/repo.git/': The requested URL returned error: 404",
  'remote: No route to host',
  "remote: Couldn't connect to server"
])('does not hide a remote rejection: %s', (message) => {
  expect(isTransientReviewHeadFetchError(new Error(message))).toBe(false)
})
