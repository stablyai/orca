import type { IpcMainInvokeEvent } from 'electron'
import { beforeEach, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import type { IpcHandleListener } from '../lazy-ipc-group'
import { registerGitHubIssueMutationHandlers } from './github-issue-mutation-handlers'
import { registerGitHubPRReviewHandlers } from './github-pr-review-handlers'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))

vi.mock('../../github/repositories/github-repo-routing', () => ({
  assertRegisteredGitHubRepo: () => ({ path: '/widgets', id: 'widgets', connectionId: null }),
  getGitHubRepoConnectionId: () => null,
  getGitHubLocalGitOptionArgs: () => []
}))

vi.mock('../../github/repositories/github-api-repository', () => ({
  resolveGitHubRepoExecution: async () => ({
    ownerRepo: { owner: 'acme', repo: 'widgets', host: 'github.com' },
    ghOptions: {}
  }),
  resolveIssueGitHubApiRepositorySource: async () => ({ source: null })
}))

vi.mock('../../github/work-items/github-work-item-mutation-port', () => ({
  broadcastGitHubWorkItemMutation: () => undefined
}))

const COMMENT = {
  id: 9,
  user: { login: 'me', avatar_url: '' },
  body: 'kept',
  created_at: '2026-01-01T00:00:00Z',
  html_url: 'https://github.com/acme/widgets/pull/1#issuecomment-9'
}

function handlersOf(
  register: (
    store: never,
    ipc: { handle: (channel: string, listener: IpcHandleListener) => void }
  ) => void
): Map<string, IpcHandleListener> {
  const handlers = new Map<string, IpcHandleListener>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers only pass the store to assertRegisteredGitHubRepo, which this test replaces.
  register(null as never, {
    handle: (channel, listener) => handlers.set(channel, listener)
  })
  return handlers
}

function postedBody(): string {
  const stdin = vi.mocked(ghExecFileAsync).mock.calls.at(-1)?.[1]?.stdin
  const parsed: unknown = JSON.parse(String(stdin))
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('body' in parsed) ||
    typeof parsed.body !== 'string'
  ) {
    throw new Error('gh stdin had no comment body')
  }
  return parsed.body
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only event.sender.id, and the broadcast that uses it is replaced.
const event = { sender: { id: 1 } } as IpcMainInvokeEvent
const indented = '    if user:\n        return'

beforeEach(() => {
  vi.mocked(ghExecFileAsync).mockReset()
  vi.mocked(ghExecFileAsync).mockResolvedValue({
    stdout: JSON.stringify(COMMENT),
    stderr: ''
  })
})

it('sends a new pull request comment with its indented first line', async () => {
  const addIssueComment = handlersOf(registerGitHubIssueMutationHandlers).get('gh:addIssueComment')!

  await addIssueComment(event, {
    repoPath: '/widgets',
    number: 4,
    body: indented,
    type: 'pr',
    prRepo: { owner: 'acme', repo: 'widgets', host: 'github.com' }
  })

  expect(postedBody()).toBe(indented)
})

it('sends a review-thread reply with its indented first line', async () => {
  const reply = handlersOf(registerGitHubPRReviewHandlers).get('gh:addPRReviewCommentReply')!

  await reply(event, {
    repoPath: '/widgets',
    prNumber: 4,
    commentId: 8,
    body: indented
  })

  expect(postedBody()).toBe(indented)
})

it('sends a new review comment with its indented first line', async () => {
  const addReviewComment = handlersOf(registerGitHubPRReviewHandlers).get('gh:addPRReviewComment')!

  await addReviewComment(event, {
    repoPath: '/widgets',
    prNumber: 4,
    commitId: 'abc',
    path: 'src/app.ts',
    line: 3,
    body: indented
  })

  expect(postedBody()).toBe(indented)
})

it('still refuses a comment that is only whitespace', async () => {
  const addIssueComment = handlersOf(registerGitHubIssueMutationHandlers).get('gh:addIssueComment')!

  await expect(
    addIssueComment(event, { repoPath: '/widgets', number: 4, body: '   \n' })
  ).resolves.toMatchObject({ ok: false })
  expect(ghExecFileAsync).not.toHaveBeenCalled()
})
