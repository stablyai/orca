// Invariant: a bot never comments as its owner on the Linear issue that woke it, even when its
// worktree is relinked to that issue while the comment is being sent.
import { afterEach, expect, it, vi } from 'vitest'
import { createLinearClient } from '../../../../../linear/requests/linear-sdk'
import { setMainHttpClient } from '../../../../../network/http-client'
import { createRuntimeLinearCommands } from '../../../../integrations/linear/runtime-linear-commands'
import { LINEAR_AGENT_ACCESS_METHODS } from './linear-agent-access'

const workspace = { id: 'workspace-1', organizationName: 'Acme' }
const credential = { apiUrl: 'http://127.0.0.1:9/graphql', apiKey: 'lin_api_key' }

vi.mock('../../../../../linear/accounts/linear-account-client', () => ({
  isAuthError: () => false,
  getStatus: async () => ({ connected: true, workspaces: [workspace] }),
  getClients: async () => [{ workspace, credential, client: createLinearClient(credential) }],
  getPublicFileUrlClient: () => createLinearClient(credential)
}))
vi.mock('../../bots/access/write-turn', () => ({
  readBotWriteTurn: async () => ({
    bot: { name: 'Scout' },
    turn: { askers: [{ kind: 'owner' }], wokenAt: { source: 'linear', placeId: 'ENG-2' } },
    inConversation: true
  })
}))

afterEach(() => setMainHttpClient(null))

/** Comments on the current issue; `relinkTo` relinks the worktree once Orca has read that issue. */
async function commentOnCurrentIssue(linked: string, relinkTo = linked) {
  let linkedLinearIssue = linked
  const commentedOn: string[] = []
  setMainHttpClient({
    fetch: async (_url, init) => {
      const { query, variables } = JSON.parse(String(init?.body))
      if (query.includes('mutation CommentCreate')) {
        commentedOn.push(variables.input.issueId)
        return Response.json({
          data: { commentCreate: { success: true, comment: { id: 'comment-1' } } }
        })
      }
      if (query.includes('OrcaLinearCommentByUuid')) {
        const issue = { id: commentedOn[0], identifier: 'ENG', url: 'https://linear.app/acme' }
        return Response.json({ data: { comment: { id: 'comment-1', issue } } })
      }
      linkedLinearIssue = relinkTo
      const identifier = variables.id
      return Response.json({ data: { issue: { id: `id-of-${identifier}`, identifier } } })
    },
    proxySession: () => null
  })
  const linkedWorktree = () => ({
    id: 'w1',
    path: process.cwd(),
    linkedLinearIssue,
    linkedLinearIssueWorkspaceId: workspace.id
  })
  const { comments } = createRuntimeLinearCommands({
    runtimeAvailable: () => true,
    showTerminal: () => Promise.reject(new Error('unused')),
    resolveWorkspaceSelector: () => Promise.reject(new Error('unused')),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolving the current issue reads only these worktree fields.
    listResolvedWorktrees: async () => [linkedWorktree() as never],
    setWorktreeMeta: () => {},
    emitClientEvent: () => {}
  })
  const parts = { bots: { getConnectorCloud: () => null } }
  const runtime = Object.assign(comments, { parts })
  const method = LINEAR_AGENT_ACCESS_METHODS.find(({ name }) => name === 'linear.issueAddComment')
  const params = { current: true, body: 'Done.', context: { cwd: process.cwd() } }
  const outcome = Promise.resolve(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler calls only the comment commands, and find() widens its params.
    method?.handler(params as never, { runtime } as never)
  ).then(
    () => 'commented',
    (error) => error.code
  )
  return { outcome: await outcome, commentedOn }
}

it('writes to the issue it checked when the worktree is relinked in between', async () => {
  expect(await commentOnCurrentIssue('ENG-1', 'ENG-2')).toEqual({
    outcome: 'commented',
    commentedOn: ['id-of-ENG-1']
  })
})

it('sends the bot to `orca bot reply` on the issue that woke it', async () => {
  expect(await commentOnCurrentIssue('ENG-2')).toEqual({
    outcome: 'linear_waking_issue',
    commentedOn: []
  })
})
