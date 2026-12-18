// Commands that act on a desktop window, or that hand work back to the caller's own Orca, refuse a
// WSL host relayed by another computer instead of acting on the wrong machine.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { WORKTREE_ACTIVATE_HANDLERS } from '../workspaces/worktree-activate'
import { refuseAgentServerRoute } from '../orchestration/identity/agent-server-route'

vi.mock('../runtime/client', () => ({
  // The caller's own Orca vouches that this is one of its agents.
  RuntimeClient: class {
    async call() {
      return {
        id: 'c',
        ok: true,
        result: { caller: { id: 'agent' } },
        _meta: { runtimeId: 'local' }
      }
    }
  }
}))

const SELECTOR = 'relayed-wsl:windows:wsl%3AUbuntu'
const call = vi.fn()

function context(flags: [string, string][]): HandlerContext {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read only these client fields.
    client: {
      environmentSelector: SELECTOR,
      isRemote: true,
      call
    } as unknown as HandlerContext['client'],
    flags: new Map<string, string | boolean>(flags),
    cwd: '/',
    json: false,
    rawArgs: ['orchestration', 'worker-start', '--environment', SELECTOR, '--task', 't']
  }
}

beforeEach(() => {
  call.mockReset()
  vi.stubEnv('ORCA_AGENT_LAUNCH_TOKEN', 'token')
})
afterEach(() => vi.unstubAllEnvs())

describe('a relayed WSL host', () => {
  it('is refused by worktree activate before anything is sent', async () => {
    await expect(
      WORKTREE_ACTIVATE_HANDLERS['worktree activate']!(context([['worktree', 'id:r::/w']]))
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringMatching(/desktop window/)
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('is never offered to an agent as an --on server, which can’t name it', async () => {
    const refused = await refuseAgentServerRoute(
      'worker-start',
      context([['environment', SELECTOR]])
    ).catch((error: unknown) => error)
    expect(refused).toMatchObject({ code: 'agent_server_route_refused' })
    const message = refused instanceof Error ? refused.message : ''
    expect(message).toMatch(/--on can’t name a WSL host relayed by another computer/)
    expect(message).not.toContain(`--on ${SELECTOR}`)
  })
})
