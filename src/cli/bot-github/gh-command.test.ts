import { describe, expect, it } from 'vitest'
import { commandFirst, ghTarget, onlyAPersonMay, printsSignIn } from './gh-command'

const mayOnlyPerson = (args: string[], stdin = '') =>
  onlyAPersonMay(commandFirst(args), (file) => {
    if (file !== '-') {
      throw new Error('no such file')
    }
    return stdin
  })
const REVIEWS = 'repos/acme/web/pulls/3/reviews'

// The app's sign-in can approve and merge, so a spelling missed here is an approval nobody gave.
describe('what only a person may do', () => {
  it.each([
    [['pr', 'merge', '3', '--squash']],
    [['pr', '-R', 'acme/web', 'merge', '3']],
    [['-R', 'acme/web', 'pr', 'merge', '3']],
    [['--repo=acme/web', 'pr', 'review', '3', '--approve']],
    [['pr', 'review', '3', '--approve']],
    [['pr', 'review', '-ab', 'ok']],
    [['api', '-X', 'PUT', 'repos/acme/web/pulls/3/merge']],
    [['api', '--method=put', '/repos/acme/web/pulls/3/merge']],
    [['api', REVIEWS, '-f', 'event=APPROVE']],
    [['api', '-f', 'body=as /repos/acme/docs', REVIEWS, '-f', 'event=APPROVE']],
    [['api', '-f', 'commit_title=/repos/a/b', '-X', 'PUT', 'repos/acme/web/pulls/3/merge']],
    [['api', REVIEWS, '-if', 'event=APPROVE']],
    [['api', `${REVIEWS}/9/events`, '-fevent=approve']],
    [['api', 'graphql', '-f', 'query=mutation { enablePullRequestAutoMerge(input: {}) { x } }']],
    [
      [
        'api',
        'graphql',
        '-f',
        'query=mutation($e: E!) { submitPullRequestReview(input: {event: $e}) { x } }',
        '-f',
        'e=APPROVE'
      ]
    ],
    [['api', 'graphql', '-f', 'query=mutation { mergePullRequest # now\n (input: {}) { x } }']],
    [
      [
        'api',
        'graphql',
        '-f',
        'query=mutation { addPullRequestReview(input: {event : APPROVE}) { x } }'
      ]
    ],
    [['api', REVIEWS, '--input', '/no/such/file']]
  ])('refuses gh %j', (args) => {
    expect(mayOnlyPerson(args)).toBe(true)
  })

  it('reads a body from stdin', () => {
    const args = ['api', REVIEWS, '--input', '-']
    expect(mayOnlyPerson(args, '{"event": "APPROVE"}')).toBe(true)
    expect(mayOnlyPerson(args, '{"event": "COMMENT", "body": "I approve"}')).toBe(false)
    expect(mayOnlyPerson(['api', REVIEWS, '-F', 'event=@-'], 'APPROVE\n')).toBe(true)
    expect(mayOnlyPerson(['api', REVIEWS, '-F', 'body=@-'], 'APPROVE\n')).toBe(false)
  })

  it('reads a GraphQL body as GitHub does', () => {
    const sends = (query: string, variables: object | string = {}) =>
      mayOnlyPerson(
        ['api', 'graphql', '--input', '-'],
        JSON.stringify({ query, variables }, null, 2)
      )
    expect(sends('mutation {\n  mergePullRequest(input: {}) { x }\n}')).toBe(true)
    expect(sends('mutation {\tmergePullRequest\n(input: {}) { x } }')).toBe(true)
    expect(
      sends('mutation {\n  addPullRequestReview(input: {\n    event: APPROVE }) { x } }')
    ).toBe(true)
    const review = 'mutation($in: I!) {\n  addPullRequestReview(input: $in) { x }\n}'
    expect(sends(review, { in: { event: 'APPROVE' } })).toBe(true)
    expect(sends(review, JSON.stringify({ in: { event: 'APPROVE' } }))).toBe(true)
    for (const body of [
      'not\nevent: APPROVE yet',
      'document the "APPROVE" option',
      '{"event": "APPROVE"}'
    ]) {
      expect(sends(review, { in: { event: 'COMMENT', body } })).toBe(false)
    }
    const byDefault =
      'mutation($e: PullRequestReviewEvent = APPROVE) {\n  addPullRequestReview(input: {event: $e}) { x }\n}'
    expect(sends(byDefault)).toBe(true)
    const search = 'query($query: String!) { search(query: $query, type: ISSUE) { x } }'
    expect(sends(search, { query: 'mergePullRequest\n(input)' })).toBe(false)
    const comment = 'mutation($b: String!) {\n  addComment(input: {body: $b}) { x }\n}'
    expect(sends(comment, { b: 'we call\nmergePullRequest(input)' })).toBe(false)
  })

  it.each([
    [['pr', 'review', '3', '--comment', '-b', 'I approve of this']],
    [['pr', 'create', '--title', 'merge']],
    [['api', 'graphql', '-f', 'query={ x }', '-f', 'body=call mergePullRequest']],
    [['api', 'repos/acme/web/pulls/3/merge']],
    [['api', REVIEWS, '-f', 'event=COMMENT', '-f', 'body=do not "approve"']]
  ])('lets gh %j through', (args) => {
    expect(mayOnlyPerson(args)).toBe(false)
  })
})

it('never prints the sign-in', () => {
  expect(printsSignIn(['auth', 'token'])).toBe(true)
  expect(printsSignIn(['auth', 'status', '-t'])).toBe(true)
  expect(printsSignIn(['auth', 'status', '--show-token=true'])).toBe(true)
  expect(printsSignIn(['auth', 'status'])).toBe(false)
})

// A wrong repository here is a sign-in for a repository the command never named.
it('takes the repository the command names, never one from its text', () => {
  const at = (args: string[]) => ghTarget(args, {}, 'git@github.com:acme/web.git')
  const repository = (name: string) => ({ kind: 'repository', repository: name })
  expect(at(['pr', 'create', '--body', 'https://github.com/x/y/pull/3'])).toEqual(
    repository('acme/web')
  )
  expect(at(['pr', 'view', 'https://github.com/acme/api/pull/3'])).toEqual(repository('acme/api'))
  expect(at(['pr', 'list', '-R', 'acme/docs'])).toEqual(repository('acme/docs'))
  expect(at(['api', 'repos/{owner}/{repo}/pulls'])).toEqual(repository('acme/web'))
  for (const before of ['checkout --detach', 'view -c', 'review --comment', 'close -d']) {
    expect(at(['pr', ...before.split(' '), 'https://github.com/acme/api/pull/3'])).toEqual(
      repository('acme/api')
    )
  }
  for (const flag of ['--branch', '-b', '--default-branch', '--homepage', '-h']) {
    expect(at(['repo', 'edit', flag, 'feat/login'])).toEqual(repository('acme/web'))
  }
  expect(at(['repo', 'view', 'acme/api'])).toEqual(repository('acme/api'))
  expect(at(['api', 'graphql', '-fowner=acme', '-Fname=api', '-fquery={}'])).toEqual(
    repository('acme/api')
  )
  const query = 'query={ repository(name: "api", owner: "acme") { id } }'
  expect(at(['api', 'graphql', '-f', query])).toEqual(repository('acme/api'))
  expect(at(['issue', 'close', '3', '-c', 'https://github.com/x/y/pull/9'])).toEqual(
    repository('acme/web')
  )
  expect(at(['api', 'https://api.github.com/repos/acme/api/pulls'])).toEqual(repository('acme/api'))
  expect(at(['api', 'repos/:owner/:repo/pulls'])).toEqual(repository('acme/web'))
  for (const remote of ['https://me@github.com/a/b.git', 'ssh://git@ssh.github.com:443/a/b.git']) {
    expect(ghTarget(['pr', 'list'], {}, remote)).toEqual(repository('a/b'))
  }
  expect(ghTarget(['pr', 'list'], {}, 'https://gitlab.com/a/b')).toEqual({
    kind: 'elsewhere'
  })
  expect(at(['pr', 'list', '-R', 'ghe.example.com/a/b'])).toEqual({ kind: 'elsewhere' })
  // Unencrypted, where a sign-in must never go.
  expect(at(['api', 'http://api.github.com/repos/acme/web'])).toEqual({ kind: 'elsewhere' })
})
