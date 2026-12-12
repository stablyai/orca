import { describe, expect, it } from 'vitest'
import { createBotSessionMentions } from './bot-session-mentions'
import {
  newWorktreeMentionToken,
  repoMentionToken,
  worktreeMentionToken
} from '../../shared/bots/bot-workspace-mention-context'
import { composeWorktreeId } from '../../shared/worktree/id'

describe('createBotSessionMentions workspace context', () => {
  it('resolves repo, worktree, new-worktree, and missing targets while ignoring quoted spans', async () => {
    const wtId = composeWorktreeId('repo-1', '/code/app/.worktrees/feat-auth')
    const resolveMentions = createBotSessionMentions({
      botById: () => undefined,
      repos: () => [
        {
          id: 'repo-1',
          displayName: 'my-app',
          path: '/code/app',
          badgeColor: '#000',
          addedAt: 1
        }
      ],
      resolveWorktree: async (id) =>
        id === wtId
          ? {
              id: wtId,
              repoId: 'repo-1',
              path: '/code/app/.worktrees/feat-auth',
              branch: 'feat/auth',
              displayName: 'feat-auth'
            }
          : null
    })

    const quotedPrefix = `Earlier: ${repoMentionToken({ id: 'missing-repo', displayName: 'Quoted' })}\n\n`
    const userText = `Work in ${worktreeMentionToken({ id: wtId, label: 'feat/auth' })} or ${newWorktreeMentionToken({ id: 'repo-1', displayName: 'my-app' })} (and ${repoMentionToken({ id: 'gone', displayName: 'Gone' })})`
    const context = await resolveMentions('session-1', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: `${quotedPrefix}${userText}` }],
      quoted: [[0, quotedPrefix.length]]
    })

    expect(context).not.toBeNull()
    expect(context).not.toContain('missing-repo')
    expect(context).toContain('feat/auth')
    expect(context).toContain("--worktree 'id:")
    expect(context).toContain("--worktree new-child --repo 'id:repo-1'")
    expect(context).toContain('no longer registered')
  })
})
