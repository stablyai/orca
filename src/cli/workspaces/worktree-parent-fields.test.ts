import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveCreateParentFields } from './worktree-parent-fields'
import { RuntimeClient } from '../runtime/client'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { WorktreeResolveCallerParent } from '../../shared/rpc-contract/workspaces/worktree-query-params'
import { WorktreeCreate } from '../../shared/rpc-contract/workspaces/worktree-create-params'
import { WORKTREE_CROSS_STORE_LINEAGE_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'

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

  it('forwards botOwner with originChatSessionId for remote explicit --parent-worktree --parent-environment local under the same bot (#70885)', async () => {
    process.env[ORCA_AGENT_SESSION_ID_ENV] = 'sess-investigate'
    const stamp = {
      installationId: 'inst-alpha',
      botId: 'agent-nova',
      how: 'created' as const,
      originChatSessionId: 'sess-investigate'
    }
    const crossStoreParent = {
      installationId: 'inst-alpha',
      workspaceKey: 'folder:bot-home-nova' as const,
      instanceId: 'bot-home-nova',
      botOwned: true as const
    }
    vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async (method) => {
      if (method === 'worktree.show') {
        return stub({
          result: { worktree: { id: 'folder:bot-home-nova' }, botOwned: true }
        })
      }
      if (method === 'worktree.lineageList') {
        return stub({ result: { installationId: 'inst-alpha' } })
      }
      if (method === 'worktree.resolveCallerParent') {
        return stub({
          result: { parent: crossStoreParent, source: 'caller-session', botOwner: stamp }
        })
      }
      throw new Error(`unexpected local call: ${method}`)
    })

    const remoteClient = stub<RuntimeClient>({
      isRemote: true,
      userDataPath: '/tmp/orca-cli',
      call: vi.fn(async (method: string) => {
        if (method === 'status.get') {
          return stub({
            result: { capabilities: [WORKTREE_CROSS_STORE_LINEAGE_RUNTIME_CAPABILITY] }
          })
        }
        throw new Error(`unexpected remote call: ${method}`)
      })
    })
    const parentFields = await resolveCreateParentFields(remoteClient, {
      explicitParent: {
        parentWorktree: 'folder:bot-home-nova',
        parentEnvironment: { route: 'local', name: 'local' }
      },
      inferredParent: undefined,
      cwd: '/tmp',
      flags: new Map<string, string | boolean>([
        ['parent-worktree', 'folder:bot-home-nova'],
        ['parent-environment', 'local']
      ]),
      cwdContext: {},
      callerTerminalHandle: undefined,
      noParent: false
    })

    expect(parentFields).toEqual({
      crossStoreParent,
      noParent: false,
      botOwner: stamp
    })
    const parsedCreate = WorktreeCreate.parse({ repo: 'repo-demo', ...parentFields })
    expect(parsedCreate.botOwner).toEqual(stamp)
  })
})
