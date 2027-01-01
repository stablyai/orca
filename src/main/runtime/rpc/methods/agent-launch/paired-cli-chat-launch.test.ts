import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import type { AgentLaunchResult } from '#shared/agent-launch/contracts/agent-launch-intent'
import type { AgentShowResult } from '#shared/agent-conversations/agent-conversation-contracts'
import {
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { StructuredAgentCreateSupportReply } from '#shared/agent-session/lifecycle/operations/structured-agent-create-support-reply'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '#shared/remote-runtime/cli-agent-caller-capability'
import { pairedRuntimeConnectionFromOffer } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '#shared/remote-runtime/pairing/pairing'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import { RemoteRuntimeRequestConnection } from '#shared/remote-runtime/requests/remote-runtime-request-connection'
import {
  AgentLaunch,
  AgentLaunchReplay
} from '#shared/rpc-contract/agent-launch/agent-launch-params'
import {
  sendWebSocketRequest,
  sendWebSocketRequestWithStatusPreflight
} from '../../../../../cli/runtime/connection/websocket-transport'
import { agentHookRuntimeDeps } from '../../../../agent-hooks/runtime/agent-hook-runtime-deps'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { gitExecFileAsync } from '../../../../git/command-runner/git-exec-file'
import { createStructuredAgentSessionLogger } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  AuthorityRuntime,
  authorityProfile,
  root,
  savedIds
} from '../../../agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { openTestAgentSessionRecordStoreSlot } from '../../../agent-session/records/agent-session-record-store-test-harness'
import { StructuredSessionCreates } from '../../../session-tabs/chat/structured-session-creates'
import { AgentStatusObservedPaneIdentities } from '../../../terminal/identity/agent-status-observed-pane-identity'
import { chatTabCommandsSettled } from '../../../terminal/layout/session-layout-apply.test-fixture'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { OrcaRuntimeRpcServer } from '../../server/runtime-rpc'
import { AGENT_CONVERSATION_METHODS } from '../agent-conversations/agent-conversation-methods'
import { STATUS_METHODS } from '../host-management/status'
import { clientRendersStructuredAgent } from '../structured-sessions/structured-agent-session-policy'
import { AGENT_LAUNCH_METHODS } from './agent-launch'
import { agentLaunchRefusalError } from './agent-launch-execution-outcome'

const OLDER_PAIRED_CLI_CAPABILITIES: readonly RuntimeCapability[] = [
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  CLI_AGENT_CALLER_CLIENT_CAPABILITY
]

const LEGACY_PAIRED_UI_CAPABILITIES: readonly RuntimeCapability[] = [
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
]

const openServers: OrcaRuntimeRpcServer[] = []
const openClients: RemoteRuntimeRequestConnection[] = []

afterEach(async () => {
  for (const client of openClients.splice(0)) {
    client.close()
  }
  await Promise.all(openServers.splice(0).map((server) => server.stop()))
})

async function initRealGitRepo(repoPath: string): Promise<void> {
  await gitExecFileAsync(['init', '--quiet', repoPath], { cwd: root })
  await gitExecFileAsync(['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: repoPath })
  await gitExecFileAsync(['config', 'user.name', 'Paired CLI Test'], { cwd: repoPath })
  await gitExecFileAsync(['config', 'user.email', 'test@example.com'], { cwd: repoPath })
  await gitExecFileAsync(['config', 'core.hooksPath', join(root, 'no-hooks')], { cwd: repoPath })
  await gitExecFileAsync(['commit', '--quiet', '--allow-empty', '-m', 'base'], { cwd: repoPath })
}

const LEGACY_ORCAD_LAUNCH_CALLERS = {
  phone: 'execution-host' as const,
  teammate: {
    class: 'scoped' as const,
    hostWindow: 'none' as const,
    homeTabs: 'ownWorkspace' as const
  }
}

const LEGACY_ORCAD_LAUNCH_METHODS = [
  defineLayoutWriteMethod({
    name: 'agent.launch',
    permission: 'workspace',
    share: 'not-shared',
    callers: LEGACY_ORCAD_LAUNCH_CALLERS,
    params: AgentLaunch,
    handler: async (params, context) => {
      if (!clientRendersStructuredAgent(context.clientCapabilities, params.agent)) {
        throw agentLaunchRefusalError({
          code: 'agent_launch_surface_unavailable',
          message: "this client can't show this agent's chats"
        })
      }
      return { mode: 'structured' as const }
    }
  }),
  defineLayoutWriteMethod({
    name: 'agent.launchReplay',
    permission: 'workspace',
    share: 'not-shared',
    callers: LEGACY_ORCAD_LAUNCH_CALLERS,
    params: AgentLaunchReplay,
    handler: async (params, context) => {
      if (!clientRendersStructuredAgent(context.clientCapabilities, params.agent)) {
        throw agentLaunchRefusalError({
          code: 'agent_launch_surface_unavailable',
          message: "this client can't show this agent's chats"
        })
      }
      return { mode: 'structured' as const }
    }
  })
]

async function openHeadlessPairedServer(
  options: {
    agentDefaultSurface?: 'chat' | 'terminal'
    createSupport?: (agent: string) => StructuredAgentCreateSupportReply
    legacyHostCallerGate?: boolean
  } = {}
) {
  const base = await authorityProfile([], { records: [] })
  const repoPath = join(root, 'repo-1')
  await initRealGitRepo(repoPath)
  base.profile.addRepo({
    id: 'repo-1',
    path: repoPath,
    displayName: 'orca',
    badgeColor: '#000000',
    addedAt: 1
  })
  base.profile.updateSettings({
    agentDefaultSurface: options.agentDefaultSurface ?? 'terminal',
    workspaceDir: join(root, 'workspaces'),
    nestWorkspaces: false
  })
  const runtime = new AuthorityRuntime(
    base.profile,
    undefined,
    agentHookRuntimeDeps(agentHookServer, new AgentStatusObservedPaneIdentities(), () =>
      base.profile.getSettings()
    )
  )
  const createdTerminals: { worktree: string; startupAgent?: string }[] = []

  vi.spyOn(StructuredSessionCreates.prototype, 'support').mockImplementation(
    async (_place, agent) => options.createSupport?.(agent) ?? { supported: true }
  )
  vi.spyOn(runtime.parts.launches, 'createTerminal').mockImplementation(
    async (worktree, terminalOptions) => {
      const resolvedWorktree = worktree ?? ''
      const index = createdTerminals.length + 1
      createdTerminals.push({
        worktree: resolvedWorktree,
        startupAgent: terminalOptions?.startupAgent
      })
      return {
        handle: `term_${index}`,
        paneKey: `550e8400-e29b-41d4-a716-44665544000${index}:leaf-${index}`,
        worktreeId: resolvedWorktree.replace(/^id:/, ''),
        ptyId: `pty-${index}`,
        title: 'Terminal'
      }
    }
  )

  await openTestAgentSessionRecordStoreSlot({
    stateDirectory: root,
    hostId: 'local',
    legacySessionTabIds: runtime.capturedSelection(),
    teammateHomeBots: () => [],
    logger: createStructuredAgentSessionLogger()
  })
  await runtime.openAgentSessionRecordStore()
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new Error('Expected structured agent session host to be installed')
  }
  host.stopDelivery()
  vi.spyOn(host.deps.adapter, 'acquire').mockRejectedValue(
    new Error('test stops before spawning external provider CLI')
  )

  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath: root,
    enableWebSocket: true,
    wsPort: 0,
    methods: [
      ...STATUS_METHODS,
      ...(options.legacyHostCallerGate ? LEGACY_ORCAD_LAUNCH_METHODS : AGENT_LAUNCH_METHODS),
      ...AGENT_CONVERSATION_METHODS
    ]
  })
  await server.start()
  openServers.push(server)

  const offer = server.createPairingOffer({ address: '127.0.0.1', name: 'Paired CLI host' })
  const pairing = offer.available && parsePairingCode(offer.pairingUrl)
  if (!pairing) {
    throw new Error('Expected pairing offer from test RPC server')
  }
  const connection = pairedRuntimeConnectionFromOffer(pairing)
  const cli = {
    call: <TResult>(method: string, params: unknown) =>
      sendWebSocketRequest<TResult>(connection, method, params, 10_000),
    callWithPreflight: <TResult>(method: string, params: unknown) =>
      sendWebSocketRequestWithStatusPreflight<TResult>(connection, method, params, 10_000, () => {})
  }
  const connect = (capabilities: readonly RuntimeCapability[]) => {
    const client = new RemoteRuntimeRequestConnection(connection, capabilities)
    openClients.push(client)
    return {
      call: <TResult>(method: string, params: unknown) =>
        client.request<TResult>(method, params, 10_000)
    }
  }

  return {
    ...base,
    runtime,
    cli,
    connect,
    createdTerminals
  }
}

function nextOperationId(): string {
  return createStructuredAgentSessionOperationId(randomUUID)
}

describe('paired CLI structured chat launches on a headless runtime', () => {
  it('launches structured chats via --surface chat for both current and older paired CLIs, journals prompts, and attaches workspace tabs and places', async () => {
    const rig = await openHeadlessPairedServer({ agentDefaultSurface: 'terminal' })
    const currentCli = rig.cli
    const olderCli = rig.connect(OLDER_PAIRED_CLI_CAPABILITIES)

    const antigravity = await currentCli.call<AgentLaunchResult>('agent.launchReplay', {
      operationId: nextOperationId(),
      agent: 'antigravity',
      surface: 'chat',
      target: { kind: 'existing', worktree: rig.workspace },
      presentation: 'background',
      prompt: { text: 'Inspect the paired layout', delivery: 'submit' },
      launchSource: 'cli'
    })
    expect(antigravity.ok).toBe(true)
    if (!antigravity.ok || antigravity.result.outcome.kind !== 'structured') {
      throw new Error('Expected structured antigravity launch')
    }
    expect(antigravity.result.receipt).toMatchObject({
      mode: 'structured',
      preferred: 'structured',
      reason: 'requested'
    })
    expect(antigravity.result.prompt).toMatchObject({
      delivery: 'submit',
      outcome: 'journaled'
    })

    const piFromOlderCli = await olderCli.call<AgentLaunchResult>('agent.launchReplay', {
      operationId: nextOperationId(),
      agent: 'pi',
      surface: 'chat',
      target: { kind: 'existing', worktree: rig.workspace },
      presentation: 'background',
      prompt: { text: 'Verify host CLI caller exemption', delivery: 'submit' },
      launchSource: 'cli'
    })
    expect(piFromOlderCli.ok).toBe(true)
    if (!piFromOlderCli.ok || piFromOlderCli.result.outcome.kind !== 'structured') {
      throw new Error('Expected structured pi launch from older paired CLI')
    }
    expect(piFromOlderCli.result.prompt).toMatchObject({
      delivery: 'submit',
      outcome: 'journaled'
    })

    await chatTabCommandsSettled()
    const clientTabs = await rig.runtime.listMobileSessionTabs(rig.workspace)
    expect(clientTabs.tabs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'agent-session',
          sessionId: antigravity.result.outcome.sessionId,
          agent: 'antigravity'
        }),
        expect.objectContaining({
          type: 'agent-session',
          sessionId: piFromOlderCli.result.outcome.sessionId,
          agent: 'pi'
        })
      ])
    )
    expect(savedIds(rig)).toEqual(
      expect.arrayContaining([
        antigravity.result.outcome.sessionId,
        piFromOlderCli.result.outcome.sessionId
      ])
    )

    const shown = await currentCli.call<AgentShowResult>('agent.show', {
      id: antigravity.result.outcome.sessionId
    })
    expect(shown.ok).toBe(true)
    if (!shown.ok) {
      throw new Error('Expected agent.show to succeed')
    }
    expect(shown.result.places).toEqual([
      expect.objectContaining({
        orcaSessionId: antigravity.result.outcome.sessionId,
        kind: 'chat',
        agent: 'antigravity',
        worktreeId: rig.workspace
      })
    ])
  })

  it('respects the host Chat default when --surface is omitted and attaches create-worktree chat launches cleanly', async () => {
    const rig = await openHeadlessPairedServer({ agentDefaultSurface: 'chat' })
    const cli = rig.cli

    const defaultChat = await cli.callWithPreflight<AgentLaunchResult>('agent.launch', {
      agent: 'antigravity',
      target: { kind: 'existing', worktree: rig.workspace },
      presentation: 'background',
      prompt: { text: 'Use host chat default', delivery: 'submit' },
      launchSource: 'cli'
    })
    expect(defaultChat.ok).toBe(true)
    if (!defaultChat.ok) {
      throw new Error('Expected default chat launch to succeed')
    }
    expect(defaultChat.result).toMatchObject({
      outcome: { kind: 'structured' },
      receipt: { mode: 'structured', preferred: 'structured', reason: 'user_default' },
      prompt: { delivery: 'submit', outcome: 'journaled' }
    })

    const createdWorktreeChat = await cli.call<AgentLaunchResult>('agent.launchReplay', {
      operationId: nextOperationId(),
      agent: 'antigravity',
      surface: 'chat',
      target: {
        kind: 'create-worktree',
        create: {
          repo: 'id:repo-1',
          name: 'remote-chat-wt',
          baseBranch: 'refs/heads/main',
          activate: false
        }
      },
      presentation: 'background',
      prompt: { text: 'Start in new worktree chat', delivery: 'submit' },
      launchSource: 'cli'
    })
    expect(createdWorktreeChat.ok).toBe(true)
    if (!createdWorktreeChat.ok || createdWorktreeChat.result.outcome.kind !== 'structured') {
      throw new Error('Expected create-worktree chat launch to succeed')
    }
    expect(rig.createdTerminals).toEqual([])
    expect(createdWorktreeChat.result.prompt).toMatchObject({
      delivery: 'submit',
      outcome: 'journaled'
    })

    await chatTabCommandsSettled()
    const createdTabs = await rig.runtime.listMobileSessionTabs(
      createdWorktreeChat.result.worktreeId
    )
    expect(createdTabs.tabs).toEqual([
      expect.objectContaining({
        type: 'agent-session',
        sessionId: createdWorktreeChat.result.outcome.sessionId,
        agent: 'antigravity'
      })
    ])

    const shownCreated = await cli.call<AgentShowResult>('agent.show', {
      id: createdWorktreeChat.result.outcome.sessionId
    })
    expect(shownCreated.ok).toBe(true)
    if (!shownCreated.ok) {
      throw new Error('Expected agent.show for created worktree chat to succeed')
    }
    expect(shownCreated.result.places).toEqual([
      expect.objectContaining({
        orcaSessionId: createdWorktreeChat.result.outcome.sessionId,
        kind: 'chat',
        agent: 'antigravity',
        worktreeId: createdWorktreeChat.result.worktreeId
      })
    ])
  })

  it('negotiates structured chat capabilities on agent.launch and agent.launchReplay against older hosts without widening unrelated RPCs', async () => {
    const rig = await openHeadlessPairedServer({ legacyHostCallerGate: true })

    const launch = await rig.cli.callWithPreflight<{ mode: 'structured' }>('agent.launch', {
      agent: 'pi',
      surface: 'chat',
      target: { kind: 'existing', worktree: rig.workspace }
    })
    expect(launch).toMatchObject({ ok: true, result: { mode: 'structured' } })

    const replay = await rig.cli.call<{ mode: 'structured' }>('agent.launchReplay', {
      operationId: nextOperationId(),
      agent: 'antigravity',
      surface: 'chat',
      target: { kind: 'existing', worktree: rig.workspace }
    })
    expect(replay).toMatchObject({ ok: true, result: { mode: 'structured' } })

    const status = await rig.cli.call<{ agentSessionsHidden?: boolean }>('status.get', {})
    expect(status).toMatchObject({
      ok: true,
      result: expect.objectContaining({ agentSessionsHidden: true })
    })
  })

  it('preserves refusal and terminal fallback for legacy UI clients, non-structured agents, and unsupported host runtimes', async () => {
    const rig = await openHeadlessPairedServer({
      agentDefaultSurface: 'chat',
      createSupport: (agent) =>
        agent === 'opencode' ? { supported: false, reason: 'wsl' } : { supported: true }
    })
    const legacyUi = rig.connect(LEGACY_PAIRED_UI_CAPABILITIES)
    const cli = rig.cli

    const legacyUiExplicit = await legacyUi.call<AgentLaunchResult>('agent.launchReplay', {
      operationId: nextOperationId(),
      agent: 'antigravity',
      surface: 'chat',
      target: { kind: 'existing', worktree: rig.workspace }
    })
    expect(legacyUiExplicit).toMatchObject({
      ok: false,
      error: {
        code: 'agent_launch_surface_unavailable',
        message: expect.stringContaining("this client can't show this agent's chats")
      }
    })

    const legacyUiDefault = await legacyUi.call<AgentLaunchResult>('agent.launchReplay', {
      operationId: nextOperationId(),
      agent: 'antigravity',
      target: { kind: 'existing', worktree: rig.workspace }
    })
    expect(legacyUiDefault).toMatchObject({
      ok: true,
      result: {
        outcome: { kind: 'terminal' },
        receipt: {
          mode: 'terminal',
          preferred: 'structured',
          reason: 'client_cannot_render_chat'
        }
      }
    })

    const nonStructuredExplicit = await cli.call<AgentLaunchResult>('agent.launchReplay', {
      operationId: nextOperationId(),
      agent: 'aider',
      surface: 'chat',
      target: { kind: 'existing', worktree: rig.workspace },
      launchSource: 'cli'
    })
    expect(nonStructuredExplicit).toMatchObject({
      ok: false,
      error: {
        code: 'agent_launch_surface_unavailable'
      }
    })

    const nonStructuredDefault = await cli.call<AgentLaunchResult>('agent.launchReplay', {
      operationId: nextOperationId(),
      agent: 'aider',
      target: { kind: 'existing', worktree: rig.workspace },
      launchSource: 'cli'
    })
    expect(nonStructuredDefault).toMatchObject({
      ok: true,
      result: {
        outcome: { kind: 'terminal' },
        receipt: {
          mode: 'terminal',
          preferred: 'structured',
          reason: 'agent_without_structured_session'
        }
      }
    })

    const unsupportedHostExplicit = await cli.call<AgentLaunchResult>('agent.launchReplay', {
      operationId: nextOperationId(),
      agent: 'opencode',
      surface: 'chat',
      target: { kind: 'existing', worktree: rig.workspace },
      launchSource: 'cli'
    })
    expect(unsupportedHostExplicit).toMatchObject({
      ok: false,
      error: {
        code: 'agent_launch_surface_unavailable'
      }
    })

    const unsupportedHostDefault = await cli.call<AgentLaunchResult>('agent.launchReplay', {
      operationId: nextOperationId(),
      agent: 'opencode',
      target: { kind: 'existing', worktree: rig.workspace },
      launchSource: 'cli'
    })
    expect(unsupportedHostDefault).toMatchObject({
      ok: true,
      result: {
        outcome: { kind: 'terminal' },
        receipt: {
          mode: 'terminal',
          preferred: 'structured',
          reason: 'wsl_execution_runtime'
        }
      }
    })
  })
})
