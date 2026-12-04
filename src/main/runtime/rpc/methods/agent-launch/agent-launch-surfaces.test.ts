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
import { agentLaunchSurfaceFactory } from './agent-launch-surfaces'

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
