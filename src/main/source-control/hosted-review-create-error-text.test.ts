import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { classifyCreatePRError } from '../github/client/create/create-pr-error-classification'
import { classifyCreateMRError } from '../gitlab/merge-requests/merge-request-creation'
import { classifyCreateError as classifyCreateGiteaPRError } from '../gitea/pull-request-creation'
import { HostedReviewApiRequestError } from './hosted-review-api-request'

const cliError = (stderr: string): Error =>
  Object.assign(new Error(stderr.trim()), { stderr, stdout: '' })

// glab 1.97 prints this, indented and wrapped at 120 columns.
const glabStderr = (project: string, error: string): string =>
  `\nCreating merge request for fix/login into main in ${project}\n\nFailed to create merge request. Created recovery file: /home/me/.config/glab-cli/recover/${project}/mr.json\nRun the command again with the '--recover' option to retry.\n          \n   ERROR  \n          \n  ${error}\n\n`

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

it.each([
  [
    'a pull request for branch "fix/authentication-loop" into branch "main" already exists:\nhttps://github.com/acme/app/pull/12\n',
    'already_exists'
  ],
  [
    'pull request create failed: GraphQL: No commits between main and fix/request-timeout (createPullRequest)\n',
    'unknown'
  ],
  [
    'HTTP 401: Bad credentials (https://api.github.com/graphql)\nTry authenticating with:  gh auth login\n',
    'auth_required'
  ],
  ['Post "https://api.github.com/graphql": net/http: TLS handshake timeout\n', 'unknown_completion']
])('gh: %j is %s', (stderr, code) => {
  expect(classifyCreatePRError(cliError(stderr), 'ac/app:main')).toMatchObject({ ok: false, code })
})

it.each([
  [
    glabStderr(
      'acme/authentication-service',
      'Post https://gitlab.com/api/v4/projects/acme%2Fauthentication-service/merge_requests: 409 {message: [Another open    \n  merge request already exists for this source branch: !5]}.'
    ),
    'already_exists'
  ],
  [
    glabStderr(
      'ac/web',
      'Post https://gitlab.test/api/v4/projects/ac%2Fweb/merge_requests: 409 {message: [Another open merge request already  \n  exists for this source branch: !5]}.'
    ),
    'already_exists'
  ],
  [
    glabStderr(
      'acme/timeout-service',
      'Post https://gitlab.com/api/v4/projects/acme%2Ftimeout-service/merge_requests: 400 {message: {target_branch: [does    \n  not exist]}}.'
    ),
    'unknown'
  ],
  [
    glabStderr(
      'acme/app',
      'Post https://gitlab.com/api/v4/projects/acme%2Fapp/merge_requests: 400 {message: {source_branch: [does not exist]}}.'
    ).replace('fix/login', 'authentication'),
    'unknown'
  ],
  [
    '\nCreating draft merge request for authentication into main in acme/app\n\n   ERROR  \n\n  Post https://gitlab.com/api/v4/projects/acme%2Fapp/merge_requests: 400 {message: {target_branch: [does not exist]}}.\n',
    'unknown'
  ],
  [
    'unable to initialize GitLab Client because no authentication source is provided. Login first\n',
    'auth_required'
  ]
])('glab: %j is %s', (stderr, code) => {
  expect(classifyCreateMRError(cliError(stderr))).toMatchObject({ ok: false, code })
})

// Gitea 28.5 response bodies for POST /repos/{owner}/{repo}/pulls.
it.each([
  [
    409,
    '{"message":"pull request already exists for these targets [id: 1, issue_id: 1, head_repo_id: 1, base_repo_id: 1, head_branch: fix/authentication, base_branch: main]","url":"https://gitea.test/api/swagger"}',
    'already_exists'
  ],
  [
    409,
    '{"message":"pull request already exists for these targets [id: 1, issue_id: 1, head_repo_id: 1, base_repo_id: 1, head_branch: authentication, base_branch: main]","url":"https://gitea.test/api/swagger"}',
    'already_exists'
  ],
  [
    404,
    '{"message":"ref \\"release/authentication\\" does not exist","url":"https://gitea.test/api/swagger"}',
    'unknown'
  ],
  [401, '{"message":"token is required","url":"https://gitea.test/api/swagger"}', 'auth_required']
])('gitea: HTTP %i %j is %s', (status, body, code) => {
  const error = new HostedReviewApiRequestError(body, { status })
  expect(classifyCreateGiteaPRError(error)).toMatchObject({ ok: false, code })
})
