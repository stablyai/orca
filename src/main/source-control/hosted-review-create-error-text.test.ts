import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { classifyCreatePRError } from '../github/client/create/create-pr-error-classification'
import { classifyCreateMRError } from '../gitlab/merge-requests/merge-request-creation'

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
  expect(classifyCreatePRError(cliError(stderr))).toMatchObject({ ok: false, code })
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
    'unable to initialize GitLab Client because no authentication source is provided. Login first\n',
    'auth_required'
  ]
])('glab: %j is %s', (stderr, code) => {
  expect(classifyCreateMRError(cliError(stderr))).toMatchObject({ ok: false, code })
})

it('glab: does not read the command line as the reason', () => {
  const stderr =
    'POST https://gitlab.com/api/v4/projects/a%2Fb/merge_requests: 400 {message: {target_branch: [does not exist]}}'
  const error = Object.assign(
    new Error(
      `Command failed: glab mr create -R a/b --target-branch main --title Fix authentication timeout --description x --yes\n${stderr}`
    ),
    { stderr, stdout: '' }
  )
  expect(classifyCreateMRError(error)).toMatchObject({ ok: false, code: 'unknown' })
})

it('glab: keeps the deadline as the reason next to partial stderr', () => {
  const error = Object.assign(new Error('glab timed out.'), {
    stderr: 'Creating merge request for fix/login into main in a/b\n',
    stdout: ''
  })
  expect(classifyCreateMRError(error)).toMatchObject({ ok: false, code: 'unknown_completion' })
})
