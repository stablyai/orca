import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyCreatePRError } from '../github/client/create/create-pr-error-classification'
import { classifyCreateMRError } from '../gitlab/merge-requests/merge-request-creation'

const GENERIC_PR =
  'Create PR failed: GitHub could not create the pull request. Try again in a moment.'
const GENERIC_MR =
  'Create MR failed: GitLab could not create the merge request. Try again in a moment.'

// The body quotes both CLIs' error lines, so reading the command line instead of stderr leaks it.
const COMMAND_LINE = [
  'Command failed: create --title Private title --description Private body',
  'pull request create failed: GraphQL: Private body (createPullRequest)',
  'POST https://gitlab.com/api/v4/projects/a%2Fb/merge_requests: 422 {message: [Private body]}'
].join('\n')

const cliError = (stderr: string): Error =>
  Object.assign(new Error(`${COMMAND_LINE}\n${stderr}`), { stderr, stdout: '' })

describe('a refused create shows only the reason the server printed', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    [
      "pull request create failed: GraphQL: Head sha can't be blank, No commits between main and feature (createPullRequest)\n",
      "Create PR failed: Head sha can't be blank, No commits between main and feature"
    ],
    [
      'Warning: 1 uncommitted change\npull request create failed: GraphQL: Body is too long (maximum is 65536 characters) (createPullRequest)\n',
      'Create PR failed: Body is too long (maximum is 65536 characters)'
    ],
    [
      'pull request create failed: HTTP 422: Validation Failed (https://api.github.com/repos/a/b/pulls)\nBase ref must be a branch\n',
      'Create PR failed: Base ref must be a branch'
    ],
    [
      'pull request create failed: GraphQL: No access to https://ghe.test/a/b?access_token=abc123 (createPullRequest)\n',
      'Create PR failed: No access to https://ghe.test/a/b?access_token=[redacted:labeled-kv]'
    ],
    [
      'pull request create failed: HTTP 502: 502 Bad Gateway (https://api.github.com/graphql)\n',
      GENERIC_PR
    ],
    ['', GENERIC_PR]
  ])('gh: %j', (stderr, expected) => {
    expect(classifyCreatePRError(cliError(stderr))).toMatchObject({ ok: false, error: expected })
  })

  it.each([
    // glab 1.80+ wraps at 120 columns, inside the URL too, and ends with a period.
    [
      '\n   ERROR  \n          \n  Post https://gitlab.com/api/v4/projects/platform%2Fbilling-   \n  service/merge_requests: 422 {message: [Source project is not a   \n  fork of the target project]}.   \n\n',
      'Create MR failed: Source project is not a fork of the target project'
    ],
    [
      'ERROR: POST https://gitlab.com/api/v4/projects/a%2Fb/merge_requests: 400 {message: {source_branch: [does not exist]}}\n\n',
      'Create MR failed: source_branch: does not exist'
    ],
    ['', GENERIC_MR]
  ])('glab: %j', (stderr, expected) => {
    expect(classifyCreateMRError(cliError(stderr))).toMatchObject({ ok: false, error: expected })
  })
})
