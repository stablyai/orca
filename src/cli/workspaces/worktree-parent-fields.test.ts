import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveCreateParentFields } from './worktree-parent-fields'
import { RuntimeClient } from '../runtime/client'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { WorktreeResolveCallerParent } from '../../shared/rpc-contract/workspaces/worktree-query-params'
import { WorktreeCreate } from '../../shared/rpc-contract/workspaces/worktree-create-params'
import type * as ParentEnvironment from './worktree-parent-environment'

const BOT_HOME_PARENT = {
  installationId: 'inst-alpha',
  workspaceKey: 'folder:home-nova',
  instanceId: 'home-nova'
}
vi.mock('./worktree-parent-environment', async (original) => ({
  ...(await original<typeof ParentEnvironment>()),
  resolveCrossEnvironmentParent: async () => BOT_HOME_PARENT
}))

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

  it.each([
    ['its own home', BOT_HOME_PARENT, true],
    ["another bot's home", { ...BOT_HOME_PARENT, workspaceKey: 'folder:home-other' }, false]
  ])(
    "forwards the creating chat's botOwner only when a bot chat names %s as a server workspace's parent",
    async (_name, actorHome, stamped) => {
      process.env[ORCA_AGENT_SESSION_ID_ENV] = 'sess-bug-chat'
      const stamp = {
        installationId: 'inst-alpha',
        botId: 'agent-nova',
        how: 'created' as const,
        chatId: 'sess-bug-chat'
      }
      vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async (method, params) => {
        expect(method).toBe('worktree.resolveCallerParent')
        expect(WorktreeResolveCallerParent.parse(params).callerAgentSessionId).toBe('sess-bug-chat')
        // The acting chat's own workspace (its bot's home) and the stamp for that bot.
        return stub({ result: { parent: actorHome, source: 'env-workspace', botOwner: stamp } })
      })
      const remoteClient = stub<RuntimeClient>({ isRemote: true, userDataPath: '/tmp/orca-cli' })

      const parentFields = await resolveCreateParentFields(remoteClient, {
        explicitParent: {
          parentWorktree: 'folder:home-nova',
          parentEnvironment: { route: 'local', name: 'local' }
        },
        inferredParent: undefined,
        cwd: '/tmp',
        flags: new Map(),
        cwdContext: {},
        callerTerminalHandle: undefined,
        noParent: false
      })

      const parsedCreate = WorktreeCreate.parse({ repo: 'repo-demo', ...parentFields })
      expect(parsedCreate.crossStoreParent).toEqual(BOT_HOME_PARENT)
      expect(parsedCreate.botOwner).toEqual(stamped ? stamp : undefined)
    }
  )
})
