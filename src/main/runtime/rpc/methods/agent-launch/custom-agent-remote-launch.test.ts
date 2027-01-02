import { afterEach, expect, it, vi } from 'vitest'
import { UNRESOLVED_OWNER_HOST_ID } from '#shared/execution-host/execution-host'
import { SshHostNotServedError } from '../../../../providers/ssh-host-not-served-error'
import {
  clearSshHostServerStatus,
  setSshHostServerStatus
} from '../../../../ssh/host-server/ssh-host-server-status'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import type { RpcContext } from '../../core'
import { mapRuntimeError } from '../../responses/rpc-response'
import { CUSTOM_ACP_AGENT_METHODS } from './custom-acp-agent-methods'
import { CUSTOM_CLI_AGENT_METHODS } from './custom-cli-agent-methods'
import { CUSTOM_AGENT_LIST_METHODS } from './remote-custom-agent-launch'

const customAcpLaunch = CUSTOM_ACP_AGENT_METHODS[0]!
const customCliLaunch = CUSTOM_CLI_AGENT_METHODS[0]!
const customAgentList = CUSTOM_AGENT_LIST_METHODS[0]!

afterEach(() => {
  clearSshHostServerStatus('box-1')
  vi.restoreAllMocks()
})

function makeContext(options: {
  worktree: { id: string; hostId?: string }
  callWorker?: ReturnType<typeof vi.fn>
  sharedHost?: true
  clientKind?: RpcContext['clientKind']
  caller?: RpcContext['caller']
  customAcpAgents?: { id: string; name: string; command: string; args: string[] }[]
  customCliAgents?: { id: string; name: string; command: string }[]
}) {
  const resolveOrchestrationWorkerServer = vi.fn(async (environmentId: string) => ({
    environmentId,
    name: environmentId,
    peerFingerprint: 'fp-1',
    pairingRevision: 7,
    ...(options.sharedHost ? { sharedHost: true as const } : {})
  }))
  const callOrchestrationWorkerServer =
    options.callWorker ??
    vi.fn(async (_envId: string, method: string) => {
      if (method === 'settings.get') {
        return {
          settings: {
            customAcpAgents: [
              { id: 'remote-acp', name: 'Remote ACP', command: 'remote-acp', args: [] }
            ],
            customCliAgents: [{ id: 'remote-cli', name: 'Remote CLI', command: 'remote-cli' }]
          }
        }
      }
      return {
        sessionId: 'sess-remote-1',
        handle: 'agent-session:sess-remote-1',
        tabId: 'agent-session:sess-remote-1',
        worktreeId: options.worktree.id,
        customAgentId: 'remote-acp',
        customAgentName: 'Remote ACP',
        promptDelivered: true
      }
    })
  const runtime = {
    parts: {
      host: {
        requireStore: () => ({
          getSettings: () => ({
            customAcpAgents: options.customAcpAgents ?? [],
            customCliAgents: options.customCliAgents ?? []
          })
        })
      },
      layout: {
        answerLayoutWrite: async <T>(run: () => Promise<T>) => ({ ...(await run()), frameSeq: 1 })
      },
      catalog: {
        showManagedWorktree: vi.fn(async () => options.worktree)
      },
      orchestration: {
        resolveOrchestrationWorkerServer,
        callOrchestrationWorkerServer
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only the parts custom agent launch reads.
  const context = {
    runtime,
    ...(options.clientKind ? { clientKind: options.clientKind } : {}),
    ...(options.caller ? { caller: options.caller } : {})
  } as unknown as RpcContext
  return { context, resolveOrchestrationWorkerServer, callOrchestrationWorkerServer }
}

it('lists and forwards custom agents for paired remote worktrees and folder workspaces', async () => {
  const worktreeCtx = makeContext({
    worktree: { id: 'repo-1::/remote/app', hostId: 'runtime:env-1' }
  })
  const listed = await customAgentList.handler(
    { worktree: 'path:/remote/app' },
    worktreeCtx.context
  )
  expect(listed).toEqual({
    customAcpAgents: [{ id: 'remote-acp', name: 'Remote ACP' }],
    customCliAgents: [{ id: 'remote-cli', name: 'Remote CLI' }],
    remote: true
  })

  const worktreeResult = await customAcpLaunch.handler(
    {
      agent: 'remote-acp',
      worktree: 'path:/remote/app',
      prompt: 'Reply READY',
      model: 'm1',
      effort: 'high',
      presentation: 'background'
    },
    worktreeCtx.context
  )
  expect(worktreeCtx.callOrchestrationWorkerServer).toHaveBeenLastCalledWith(
    'env-1',
    'customAcpAgent.launch',
    {
      agent: 'remote-acp',
      worktree: 'id:repo-1::/remote/app',
      prompt: 'Reply READY',
      model: 'm1',
      effort: 'high',
      presentation: 'background'
    },
    expect.any(Number),
    undefined,
    { expectedEnvironmentPairingRevision: 7 }
  )
  expect(worktreeResult).toMatchObject({
    sessionId: 'sess-remote-1',
    worktreeId: 'repo-1::/remote/app',
    customAgentId: 'remote-acp'
  })

  const folderCtx = makeContext({
    worktree: { id: 'folder:fw-1', hostId: 'runtime:env-1' }
  })
  await customAcpLaunch.handler({ agent: 'remote-acp', worktree: 'folder:fw-1' }, folderCtx.context)
  expect(folderCtx.callOrchestrationWorkerServer).toHaveBeenCalledWith(
    'env-1',
    'customAcpAgent.launch',
    { agent: 'remote-acp', worktree: 'folder:fw-1' },
    expect.any(Number),
    undefined,
    { expectedEnvironmentPairingRevision: 7 }
  )
})

it('routes managed SSH servers, refuses unserved SSH states, and keeps bridged relays local', async () => {
  setSshHostServerStatus('box-1', { kind: 'managed', environmentId: 'env-ssh-1' })

  const cliCall = vi.fn(async () => ({
    terminal: { handle: 'term-1', tabId: 'tab-1', worktreeId: 'repo-1::/srv/app' },
    customAgentId: 'remote-cli',
    customAgentName: 'Remote CLI'
  }))
  const cliCtx = makeContext({
    worktree: { id: 'repo-1::/srv/app', hostId: 'ssh:box-1' },
    callWorker: cliCall
  })
  const cliResult = await customCliLaunch.handler(
    { agent: 'remote-cli', worktree: 'id:repo-1::/srv/app', prompt: 'hi' },
    cliCtx.context
  )
  expect(cliCall).toHaveBeenCalledWith(
    'env-ssh-1',
    'customCliAgent.launch',
    { agent: 'remote-cli', worktree: 'id:repo-1::/srv/app', prompt: 'hi' },
    expect.any(Number),
    undefined,
    { expectedEnvironmentPairingRevision: 7 }
  )
  expect(cliResult).toMatchObject({ customAgentId: 'remote-cli' })

  const missingCtx = makeContext({
    worktree: { id: 'repo-1::/srv/app', hostId: 'ssh:box-1' },
    callWorker: vi.fn(async () => {
      throw new OrchestrationError('selector_not_found', 'selector_not_found')
    })
  })
  await expect(
    customAcpLaunch.handler(
      { agent: 'remote-acp', worktree: 'id:repo-1::/srv/app' },
      missingCtx.context
    )
  ).rejects.toBeInstanceOf(SshHostNotServedError)

  clearSshHostServerStatus('box-1')
  const disconnectedCtx = makeContext({
    worktree: { id: 'repo-1::/srv/app', hostId: 'ssh:box-1' }
  })
  await expect(
    customAgentList.handler({ worktree: 'id:repo-1::/srv/app' }, disconnectedCtx.context)
  ).rejects.toBeInstanceOf(SshHostNotServedError)

  setSshHostServerStatus('box-1', { kind: 'setting-up', phase: 'connecting' })
  await expect(
    customAcpLaunch.handler(
      { agent: 'remote-acp', worktree: 'id:repo-1::/srv/app' },
      disconnectedCtx.context
    )
  ).rejects.toBeInstanceOf(SshHostNotServedError)

  setSshHostServerStatus('box-1', { kind: 'relay', reason: 'relay_terminals_live', bridged: true })
  const bridgedCtx = makeContext({
    worktree: { id: 'repo-1::/srv/app', hostId: 'ssh:box-1' },
    customCliAgents: [{ id: 'local-cli', name: 'Local CLI', command: 'local-cli' }]
  })
  const bridgedList = await customAgentList.handler(
    { worktree: 'id:repo-1::/srv/app' },
    bridgedCtx.context
  )
  expect(bridgedList).toEqual({
    customAcpAgents: [],
    customCliAgents: [{ id: 'local-cli', name: 'Local CLI' }],
    remote: false
  })
  expect(bridgedCtx.callOrchestrationWorkerServer).not.toHaveBeenCalled()
})

it('enforces unresolved-host, shared-host, cycle-guard, refusal, and older-host boundaries', async () => {
  const unresolvedCtx = makeContext({
    worktree: { id: 'repo-1::/app', hostId: UNRESOLVED_OWNER_HOST_ID }
  })
  await expect(
    customAcpLaunch.handler(
      { agent: 'remote-acp', worktree: 'id:repo-1::/app' },
      unresolvedCtx.context
    )
  ).rejects.toThrow('worktree_execution_host_unresolved')

  const sharedCtx = makeContext({
    worktree: { id: 'repo-1::/remote/app', hostId: 'runtime:env-shared' },
    sharedHost: true
  })
  const sharedError = await customAcpLaunch
    .handler({ agent: 'remote-acp', worktree: 'id:repo-1::/remote/app' }, sharedCtx.context)
    .catch((error: unknown) => error)
  expect(mapRuntimeError('1', { runtimeId: 'host' }, sharedError)).toMatchObject({
    error: { code: 'forbidden' }
  })
  expect(sharedCtx.callOrchestrationWorkerServer).not.toHaveBeenCalled()

  const pairedCtx = makeContext({
    worktree: { id: 'repo-1::/remote/app', hostId: 'runtime:env-1' },
    clientKind: 'runtime',
    caller: { kind: 'paired-device', deviceId: 'dev-1' }
  })
  await expect(
    customAcpLaunch.handler(
      { agent: 'remote-acp', worktree: 'id:repo-1::/remote/app' },
      pairedCtx.context
    )
  ).rejects.toThrow('Unknown custom ACP agent "remote-acp"')
  expect(pairedCtx.callOrchestrationWorkerServer).not.toHaveBeenCalled()

  const refusedCtx = makeContext({
    worktree: { id: 'repo-1::/remote/app', hostId: 'runtime:env-1' },
    callWorker: vi.fn(async () => {
      throw new OrchestrationError(
        'agent_session_operation_invalid',
        'agent_session_operation_invalid',
        {
          refusal: {
            code: 'agent_session_operation_invalid',
            details: { reason: 'agentCommandNotRunnable' }
          }
        }
      )
    })
  })
  const refusedError = await customAcpLaunch
    .handler({ agent: 'remote-acp', worktree: 'id:repo-1::/remote/app' }, refusedCtx.context)
    .catch((error: unknown) => error)
  expect(mapRuntimeError('1', { runtimeId: 'host' }, refusedError)).toMatchObject({
    error: {
      code: 'agent_session_operation_invalid',
      message: 'agent_session_operation_invalid',
      data: {
        refusal: {
          code: 'agent_session_operation_invalid',
          details: { reason: 'agentCommandNotRunnable' }
        }
      }
    }
  })

  const olderHostCtx = makeContext({
    worktree: { id: 'repo-1::/remote/app', hostId: 'runtime:env-1' },
    callWorker: vi.fn(async () => {
      throw new OrchestrationError('method_not_found', 'Unknown method')
    })
  })
  const olderError = await customAcpLaunch
    .handler({ agent: 'remote-acp', worktree: 'id:repo-1::/remote/app' }, olderHostCtx.context)
    .catch((error: unknown) => error)
  expect(mapRuntimeError('1', { runtimeId: 'host' }, olderError)).toMatchObject({
    error: {
      code: 'incompatible_runtime',
      message: 'Update Orca on the workspace host to launch custom ACP agents from the CLI.'
    }
  })
})
