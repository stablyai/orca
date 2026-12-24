import { expect, it } from 'vitest'
import { resolveGitHubPrStartPoint } from './pr-start-point'

it('reports why the server refused a PR fetch, not the ssh and server lines before it', async () => {
  const stderr = [
    "Warning: Permanently added 'git.example.com' (ED25519) to the list of known hosts.",
    'remote: ',
    'remote: ERROR: You do not have permission to view this project.',
    'remote: ',
    'fatal: Could not read from remote repository.'
  ].join('\n')

  const result = await resolveGitHubPrStartPoint({
    repoPath: '/repo',
    prNumber: 7,
    headRefName: 'feature',
    baseRefName: 'main',
    gitExec: () => Promise.reject(new Error('unexpected git call')),
    fetchRemoteTrackingRef: () => Promise.reject(new Error(stderr)),
    fetchPullRequestHeadRef: () => Promise.reject(new Error('unexpected fork fetch')),
    resolveRemote: async () => 'origin'
  })

  expect(result).toMatchObject({
    errorCode: 'fetchFailed',
    errorDetail: 'remote: ERROR: You do not have permission to view this project.'
  })
})
