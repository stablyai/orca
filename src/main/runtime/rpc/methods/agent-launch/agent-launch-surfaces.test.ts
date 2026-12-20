import { describe, expect, it, vi } from 'vitest'
import { refuse } from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { structuredLaunchSeedOptions } from '../../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentRuntimeMetadata } from '../../../agent-session/installation/structured-agent-runtime-metadata'

import type { AgentCopySettings } from '../../../../../shared/agent-launch/catalog/agent-copies'
import type { RpcContext } from '../../core'
import { executeAgentLaunch } from '../../../../agent-launch/agent-launch-executor'
import type {
  AgentLaunchSurfaceFactory,
  AgentLaunchWorkspaceFactory
} from '../../../../agent-launch/agent-launch-surface-factories'
import { agentLaunchSurfaceFactory } from './agent-launch-surfaces'

describe('agentLaunchSurfaceFactory terminal creation', () => {
  it('passes the agent copy and selected model to terminal startup', async () => {
    const runtime = {
      tabListHolderOf: async () => undefined,
      createTerminal: vi.fn<RpcContext['runtime']['createTerminal']>().mockResolvedValue({
        handle: 'term-1',
        worktreeId: 'repo::wt',
        title: null
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal creation reads only these runtime members.
    const surfaces = agentLaunchSurfaceFactory({ runtime } as unknown as RpcContext)

    await surfaces.createTerminalAgent({
      worktreeId: 'repo::wt',
      agent: 'codex',
      options: { agentCopy: 'codex.work', model: 'gpt-5.2' }
    })

    expect(runtime.createTerminal.mock.lastCall?.[1]?.sessionOptions).toEqual({
      agentCopy: 'codex.work',
      model: 'gpt-5.2'
    })
  })
})

describe('agentLaunchSurfaceFactory terminal prompt delivery', () => {
  it('routes a still-starting reuse through the startup path for its Windows proof', async () => {
    const runtime = {
      isTerminalLaunchStarting: vi.fn((handle: string) => handle === 'starting'),
      deliverStartupFollowup: vi.fn(async () => true),
      waitForTerminal: vi.fn(async () => ({
        handle: 'running',
        condition: 'tui-idle',
        satisfied: false,
        status: 'timeout',
        exitCode: null
      }))
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal prompt delivery reads only these runtime members.
    const surfaces = agentLaunchSurfaceFactory({ runtime } as unknown as RpcContext)
    const deliver = (handle: string) =>
      surfaces.deliverTerminalPrompt?.({
        handle,
        agent: 'antigravity',
        freshLaunch: false,
        prompt: { text: 'fix the bug', delivery: 'submit' }
      })

    await expect(deliver('starting')).resolves.toBe(true)
    expect(runtime.deliverStartupFollowup).toHaveBeenCalledWith(
      'starting',
      { agent: 'antigravity', prompt: 'fix the bug' },
      { agentLaunch: true, terminalCreation: undefined }
    )

    await expect(deliver('running')).resolves.toBe(false)
    expect(runtime.deliverStartupFollowup).toHaveBeenCalledTimes(1)
    expect(runtime.waitForTerminal).toHaveBeenCalledWith(
      'running',
      expect.objectContaining({ condition: 'tui-idle' })
    )
  })
})

type SeedSettings = Parameters<typeof structuredLaunchSeedOptions>[0] & AgentCopySettings
type StructuredLaunch = Parameters<
  ReturnType<typeof agentLaunchSurfaceFactory>['createStructuredSession']
>[0]

/** The options a structured launch hands the host's create, with the host stubbed to stop there. */
async function createdOptions(
  settings: SeedSettings,
  launch: Omit<StructuredLaunch, 'worktreeId'>
): Promise<unknown> {
  const record = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'sess-1' }))
  const create = vi.fn<StructuredAgentSessionHost['create']>().mockResolvedValue({
    ok: false,
    refusal: refuse(
      'agent_session_operation_invalid',
      { reason: 'requestMalformed' },
      'Test stops at chat creation.'
    )
  })
  const host = {
    create,
    deps: {
      store: { getOperationRow: () => null },
      agents: {
        definition: (provider: string) =>
          structuredAgentRuntimeMetadata(provider)?.definition ?? null
      }
    }
  }
  const runtime = {
    requireStore: () => ({ getSettings: () => settings }),
    ensureStructuredAgentSessionHost: vi.fn(async () => {}),
    resolveStructuredAgentSessionCreateIntent: vi.fn(async ({ envelope, agent }) => ({
      envelope: { ...envelope, expectedRuntimeFence: null, payloadFingerprint: '' },
      provider: agent,
      agent,
      runtimeKind: 'native' as const,
      location: { ...record.location, workspaceId: 'repo::wt' },
      accountHome: record.accountHome,
      options: structuredLaunchSeedOptions(settings, agent)
    })),
    publishStructuredAgentSessionTab: vi.fn(async () => {}),
    // No agent's Home holds this workspace: the create stamps no one and lands in the host's list.
    bots: { list: () => [] },
    teammateChatList: () => null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub ends launch at host create.
  setStructuredAgentSessionHost(host as never)
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: structured launch reads only these context fields.
    const surfaces = agentLaunchSurfaceFactory({
      runtime,
      clientCapabilities: [AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY]
    } as unknown as RpcContext)
    await expect(
      surfaces.createStructuredSession({ worktreeId: 'repo::wt', ...launch })
    ).rejects.toThrow('Test stops at chat creation.')
    expect(create).toHaveBeenCalledTimes(1)
    return create.mock.lastCall?.[1].options
  } finally {
    setStructuredAgentSessionHost(null)
  }
}

describe('agentLaunchSurfaceFactory structured model seeding', () => {
  it('seeds a CLI --model launch for that model without carrying prior model options', async () => {
    const settings = {
      nativeChatPermissionMode: 'full-access' as const,
      nativeChatSessionOptions: {
        codex: {
          model: 'gpt-6.2-terra',
          valuesByModel: {
            'gpt-6.2-terra': { effort: 'medium', serviceTier: 'fast' }
          }
        }
      }
    }
    expect(
      await createdOptions(settings, {
        agent: 'codex',
        options: { model: 'gpt-6.2-sol' },
        withoutPrompt: true
      })
    ).toEqual({ model: 'gpt-6.2-sol', permissionMode: 'full-access' })
  })

  it("starts a copy's chat picked onto a model on the copy's saved effort, unless one is named", async () => {
    const settings = {
      agentCopies: [
        {
          id: 'codex.deep',
          name: 'Deep',
          agent: 'codex' as const,
          choices: { model: 'gpt-6.2-sol', options: { effort: 'high' } }
        }
      ]
    }
    const launch = (chatOptions: Record<string, string>) =>
      createdOptions(settings, {
        agent: 'codex',
        chatOptions: { ...chatOptions, agentCopy: 'codex.deep' },
        withoutPrompt: true
      })
    expect(await launch({ model: 'gpt-6.2-sol' })).toMatchObject({
      model: 'gpt-6.2-sol',
      effort: 'high'
    })
    expect(await launch({ model: 'gpt-6.2-sol', effort: 'low' })).toMatchObject({
      model: 'gpt-6.2-sol',
      effort: 'low'
    })
  })
})

describe('executeAgentLaunch draft prompt delivery for task worktrees', () => {
  const TASK_URL = 'https://github.com/stablyai/orca/issues/57398'
  const structuredReceipt = {
    mode: 'structured' as const,
    preferred: 'structured' as const,
    reason: 'user_default' as const,
    detail: 'Started a structured chat session.'
  }
  const terminalReceipt = {
    mode: 'terminal' as const,
    preferred: 'terminal' as const,
    reason: 'user_default' as const,
    detail: 'Started a terminal agent.'
  }

  it('creates an at-rest structured chat without submitting the draft URL', async () => {
    const createWorktree = vi.fn<AgentLaunchWorkspaceFactory['createWorktree']>(async () => ({
      worktreeId: 'wt-pi',
      workspacePath: '/repo/wt-pi',
      connectionId: null,
      startupTerminalHandle: undefined
    }))
    const createStructuredSession = vi.fn<AgentLaunchSurfaceFactory['createStructuredSession']>(
      async () => ({
        sessionId: 'sess-pi',
        handle: 'agent-session:sess-pi',
        fence: 1,
        tabId: 'agent-session:sess-pi'
      })
    )
    const runtime = {
      requireStore: () => ({ getSettings: () => ({ nativeChatProviders: { pi: true } }) }),
      getStructuredAgentSessionCreateSupport: async () => ({ supported: true })
    }

    const result = await executeAgentLaunch({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: executeAgentLaunch reads only store settings and structured support here.
      runtime: runtime as unknown as RpcContext['runtime'],
      decidedMode: structuredReceipt,
      intent: {
        agent: 'pi',
        target: { kind: 'create-worktree', create: { repo: 'id:repo-1', linkedIssue: 57398 } },
        prompt: { text: TASK_URL, delivery: 'draft' }
      },
      workspaces: { createWorktree },
      surfaces: {
        createStructuredSession,
        createTerminalAgent: vi.fn<AgentLaunchSurfaceFactory['createTerminalAgent']>()
      }
    })

    expect(createWorktree).toHaveBeenCalledWith(
      expect.objectContaining({
        startupAgent: undefined,
        promisedAgentChat: true
      })
    )
    expect(createWorktree.mock.lastCall?.[0]).not.toHaveProperty('startupDraft')
    expect(createStructuredSession).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreeId: 'wt-pi',
        agent: 'pi',
        withoutPrompt: true
      })
    )
    expect(createStructuredSession.mock.lastCall?.[0]).not.toHaveProperty('firstMessage')
    expect(result.outcome).toEqual({
      kind: 'structured',
      sessionId: 'sess-pi',
      handle: 'agent-session:sess-pi',
      tabId: 'agent-session:sess-pi'
    })
    expect(result.prompt).toEqual({ delivery: 'draft', outcome: 'not-delivered' })
  })

  it('delivers startupDraft on terminal launches and structured-to-terminal downgrades', async () => {
    const createTerminalWorktree = vi.fn<AgentLaunchWorkspaceFactory['createWorktree']>(
      async () => ({
        worktreeId: 'wt-term',
        workspacePath: '/repo/wt-term',
        connectionId: null,
        startupTerminalHandle: 'term-1',
        startupTerminalPaneKey: 'tab-1:leaf-1'
      })
    )
    const deliverStartupDraft = vi.fn()
    const runtime = {
      requireStore: () => ({ getSettings: () => ({ nativeChatProviders: { pi: false } }) }),
      getStructuredAgentSessionCreateSupport: async () => ({ supported: false, reason: 'wsl' }),
      tabListHolderOf: async () => undefined,
      createTerminal: vi.fn(async () => ({ handle: 'term-2', paneKey: 'tab-2:leaf-2' })),
      deliverStartupDraft
    }

    await executeAgentLaunch({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal launch reads only store settings here.
      runtime: runtime as unknown as RpcContext['runtime'],
      decidedMode: terminalReceipt,
      intent: {
        agent: 'pi',
        target: { kind: 'create-worktree', create: { repo: 'id:repo-1', linkedIssue: 57398 } },
        prompt: { text: TASK_URL, delivery: 'draft' }
      },
      workspaces: { createWorktree: createTerminalWorktree },
      surfaces: {
        createStructuredSession: vi.fn<AgentLaunchSurfaceFactory['createStructuredSession']>(),
        createTerminalAgent: vi.fn<AgentLaunchSurfaceFactory['createTerminalAgent']>()
      }
    })

    expect(createTerminalWorktree).toHaveBeenCalledWith(
      expect.objectContaining({
        startupAgent: 'pi',
        startupDraft: TASK_URL
      })
    )

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: downgrade terminal creation exercises the real surface factory with these runtime ports.
    const realSurfaces = agentLaunchSurfaceFactory({ runtime } as unknown as RpcContext)
    await executeAgentLaunch({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: downgrade launch reads structured support and creates a terminal via the real factory.
      runtime: runtime as unknown as RpcContext['runtime'],
      decidedMode: structuredReceipt,
      intent: {
        agent: 'pi',
        target: { kind: 'create-worktree', create: { repo: 'id:repo-1', linkedIssue: 57398 } },
        prompt: { text: TASK_URL, delivery: 'draft' }
      },
      workspaces: {
        createWorktree: vi.fn<AgentLaunchWorkspaceFactory['createWorktree']>(async () => ({
          worktreeId: 'wt-downgraded',
          workspacePath: '/repo/wt-downgraded',
          connectionId: null,
          startupTerminalHandle: undefined
        }))
      },
      surfaces: realSurfaces
    })

    expect(deliverStartupDraft).toHaveBeenCalledWith('term-2', {
      agent: 'pi',
      content: TASK_URL
    })
  })
})
