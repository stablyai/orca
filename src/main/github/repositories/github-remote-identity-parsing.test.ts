import { expect, it } from 'vitest'
import { parseGitHubRemoteIdentity } from './github-remote-identity-parsing'

it('parses a Teleport transport remote', () => {
  // Why: Teleport's GitHub integration rewrites origin to `teleport://<host>/<owner>/<repo>.git`.
  expect(parseGitHubRemoteIdentity('teleport://github.com/gravitational/teleport.git')).toEqual({
    host: 'github.com',
    owner: 'gravitational',
    repo: 'teleport'
  })
})

it('treats a Teleport URL port as transport-only, not an API endpoint', () => {
  expect(parseGitHubRemoteIdentity('teleport://github.com:3080/gravitational/teleport')).toEqual({
    host: 'github.com',
    owner: 'gravitational',
    repo: 'teleport'
  })
})

it('keeps an HTTP(S) port as part of the API host', () => {
  expect(parseGitHubRemoteIdentity('https://github.example.com:8443/o/r.git')).toEqual({
    host: 'github.example.com:8443',
    owner: 'o',
    repo: 'r'
  })
})

it('does not resolve a Debian-style package URL to a GitHub repo', () => {
  expect(parseGitHubRemoteIdentity('deb://example.com/o/r')).toBeNull()
})
