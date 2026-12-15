import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveCreateParentFields } from './worktree-parent-fields'
import { RuntimeClient } from '../runtime/client'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { WorktreeResolveCallerParent } from '../../shared/rpc-contract/workspaces/worktree-query-params'
import { WorktreeCreate } from '../../shared/rpc-contract/workspaces/worktree-create-params'

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the fields read by resolveCreateParentFields.
  return value as T
}

describe('paired CLI worktree create --no-parent owner forwarding', () => {
  const prevSession = process.env[ORCA_AGENT_SESSION_ID_ENV]

  afterEach(() => {
    vi.restoreAllMocks()
    if (prevSession === undefined) {
      delete process.env[ORCA_AGENT_SESSION_ID_ENV]
    } else {
      process.env[ORCA_AGENT_SESSION_ID_ENV] = prevSession
    }
  })

  it('forwards botOwner with placement=top-level when an agent session runs --no-parent against a paired server', async () => {
    process.env[ORCA_AGENT_SESSION_ID_ENV] = 'sess-nova-home'
    const stamp = {
      installationId: 'inst-alpha',
      botId: 'agent-nova',
      how: 'created' as const
    }
    const callSpy = vi
      .spyOn(RuntimeClient.prototype, 'call')
      .mockImplementation(async (method, params) => {
        expect(method).toBe('worktree.resolveCallerParent')
        const parsed = WorktreeResolveCallerParent.parse(params)
        expect(parsed.callerAgentSessionId).toBe('sess-nova-home')
        return stub({ result: { botOwner: stamp } })
      })

    const remoteClient = stub<RuntimeClient>({ isRemote: true, userDataPath: '/tmp/orca-cli' })
    const parentFields = await resolveCreateParentFields(remoteClient, {
      explicitParent: {},
      inferredParent: undefined,
      cwd: '/tmp',
      flags: new Map(),
      cwdContext: {},
      callerTerminalHandle: undefined,
      noParent: true
    })

    expect(callSpy).toHaveBeenCalledTimes(1)
    expect(parentFields).toEqual({
      parentWorktree: undefined,
      noParent: true,
      botOwner: { ...stamp, placement: 'top-level' }
    })
    const parsedCreate = WorktreeCreate.parse({ repo: 'repo-demo', ...parentFields })
    expect(parsedCreate.noParent).toBe(true)
    expect(parsedCreate.botOwner).toEqual({ ...stamp, placement: 'top-level' })
  })

  it('skips local daemon calls when an external shell runs --no-parent against a paired server', async () => {
    delete process.env[ORCA_AGENT_SESSION_ID_ENV]
    const callSpy = vi.spyOn(RuntimeClient.prototype, 'call')
    const remoteClient = stub<RuntimeClient>({ isRemote: true, userDataPath: '/tmp/orca-cli' })

    const parentFields = await resolveCreateParentFields(remoteClient, {
      explicitParent: {},
      inferredParent: undefined,
      cwd: '/tmp',
      flags: new Map(),
      cwdContext: {},
      callerTerminalHandle: undefined,
      noParent: true
    })

    expect(callSpy).not.toHaveBeenCalled()
    expect(parentFields).toEqual({
      parentWorktree: undefined,
      noParent: true
    })
  })
})
