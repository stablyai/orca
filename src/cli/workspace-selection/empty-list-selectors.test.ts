import { describe, expect, it, vi } from 'vitest'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { AGENT_CONVERSATION_HANDLERS } from '../agents/agent-conversations'
import { INSTALLED_AGENT_HANDLERS } from '../agents/installed-agents'
import { PROJECT_HANDLERS } from '../projects/project'
import { TERMINAL_HANDLERS } from '../terminals/terminal'
import { WORKTREE_HANDLERS } from '../workspaces/worktree'

const cases: { name: string; handler: CommandHandler; flag: string; result: object }[] = [
  {
    name: 'terminal list',
    handler: TERMINAL_HANDLERS['terminal list'],
    flag: 'worktree',
    result: { terminals: [] }
  },
  {
    name: 'agent list',
    handler: AGENT_CONVERSATION_HANDLERS['agent list'],
    flag: 'worktree',
    result: { agents: [] }
  },
  {
    name: 'agent installed',
    handler: INSTALLED_AGENT_HANDLERS['agent installed'],
    flag: 'worktree',
    result: { agents: [], settings: null }
  },
  {
    name: 'worktree list',
    handler: WORKTREE_HANDLERS['worktree list'],
    flag: 'repo',
    result: { worktrees: [] }
  },
  {
    name: 'project setups',
    handler: PROJECT_HANDLERS['project setups'],
    flag: 'project',
    result: { setups: [] }
  }
]

describe('empty list selectors', () => {
  it.each(cases)(
    '$name refuses an empty selector before any RPC',
    async ({ handler, flag, result }) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an empty selector must fail before the client is used.
      const client = {
        call: vi.fn().mockResolvedValue({ result })
      } as unknown as HandlerContext['client']
      await expect(
        handler({ flags: new Map([[flag, '']]), client, cwd: '/tmp', json: true })
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: `Missing value for --${flag}`
      })
      expect(client.call).not.toHaveBeenCalled()
    }
  )
})
