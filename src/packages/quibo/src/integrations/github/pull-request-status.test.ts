import { describe, expect, it } from 'vitest'
import { createGitHubStatus, parsePullRequestStatus } from './pull-request-status'

const pullRequest = {
  number: 7,
  title: 'Add thing',
  url: 'https://github.com/acme/widgets/pull/7',
  state: 'OPEN',
  isDraft: false,
  headRefName: 'add-thing',
  reviewDecision: '',
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN'
}

function parse(statusCheckRollup: unknown[], override: object = {}) {
  return parsePullRequestStatus(JSON.stringify({ ...pullRequest, ...override, statusCheckRollup }))
}

const run = (conclusion: string, status = 'COMPLETED') => ({
  __typename: 'CheckRun',
  name: 'build',
  status,
  conclusion
})

describe('pull request status', () => {
  it('never reports a failed, unknown or unfinished check as passing', () => {
    expect(parse([run('SUCCESS'), run('CANCELLED')]).checkSummary).toBe('failing')
    expect(parse([run('SOMETHING_NEW')]).checkSummary).toBe('failing')
    expect(parse([run('', 'IN_PROGRESS'), run('SUCCESS')]).checkSummary).toBe('pending')
    expect(
      parse([{ __typename: 'StatusContext', context: 'ci', state: 'ERROR' }]).checkSummary
    ).toBe('failing')
    expect(parse([run('SKIPPED')]).checkSummary).toBe('none')
    expect(parse([], { mergeStateStatus: 'BLOCKED' }).mergeability).toBe('blocked')
  })

  it('refuses arguments that gh would read as flags', async () => {
    const github = createGitHubStatus({ program: 'quibo-no-such-gh' })
    for (const [repository, ref] of [
      ['acme/widgets', '--web'],
      ['--web', '7']
    ]) {
      await expect(github.pullRequest(repository, ref)).rejects.toMatchObject({
        kind: 'invalid-argument'
      })
    }
  })
})
