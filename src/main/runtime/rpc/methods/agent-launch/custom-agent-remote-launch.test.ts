import { afterEach, expect, it, vi } from 'vitest'
import { UNRESOLVED_OWNER_HOST_ID } from '#shared/execution-host/execution-host'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { SshHostNotServedError } from '../../../../providers/ssh-host-not-served-error'
import {
  clearSshHostServerStatus,
  setSshHostServerStatus
} from '../../../../ssh/host-server/ssh-host-server-status'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import type { RpcContext } from '../../core'
import { mapRuntimeError } from '../../responses/rpc-response'
import type * as StructuredAgentSessionCreate from '../structured-sessions/creation/structured-agent-session-create'
import { CUSTOM_ACP_AGENT_METHODS } from './custom-acp-agent-methods'
import { CUSTOM_CLI_AGENT_METHODS } from './custom-cli-agent-methods'
import { CUSTOM_AGENT_LIST_METHODS } from './remote-custom-agent-launch'

const structuredCreateMocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  commit: vi.fn()
}))

vi.mock(
  '../structured-sessions/creation/structured-agent-session-create',
  async (importOriginal) => {
    const actual = await importOriginal<typeof StructuredAgentSessionCreate>()
    return {
      ...actual,
      prepareStructuredAgentSessionCreateForWorktree: structuredCreateMocks.prepare,
      commitStructuredAgentSessionCreate: structuredCreateMocks.commit
    }
  }
)

const LEAF_REMOTE = '11111111-1111-4111-8111-111111111111'
const LEAF_SSH = '22222222-2222-4222-8222-222222222222'

const customAcpLaunch = CUSTOM_ACP_AGENT_METHODS[0]!
const customCliLaunch = CUSTOM_CLI_AGENT_METHODS[0]!
const customAgentList = CUSTOM_AGENT_LIST_METHODS[0]!

afterEach(() => {
  clearSshHostServerStatus('box-1')
  structuredCreateMocks.prepare.mockReset()
  structuredCreateMocks.commit.mockReset()
  vi.restoreAllMocks()
})

function makeContext(options: {
  worktree: { id: string; hostId?: string }
  callWorker?: ReturnType<typeof vi.fn>
  sharedHost?: true
  clientKind?: RpcContext['clientKind']
  caller?: RpcContext['caller']
  signal?: AbortSignal
  customAcpAgents?: { id: string; name: string; command: string; args: string[] }[]
  customCliAgents?: { id: string; name: string; command: string; args?: string[] }[]
  revealPane?: ReturnType<typeof vi.fn>
  selectCreated?: ReturnType<typeof vi.fn>
  createTerminal?: ReturnType<typeof vi.fn>
  focusLaunchedChatInHostWindow?: ReturnType<typeof vi.fn>
  windowNotifier?: object | null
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
  const revealPane =
    options.revealPane ??
    vi.fn(async (target: Record<string, unknown>) => ({ ...target, navigated: true }))
  const selectCreated = options.selectCreated ?? vi.fn(async () => true)
  const createTerminal =
    options.createTerminal ??
    vi.fn(async () => ({
      handle: 'term-remote-1',
      tabId: 'tab-remote-1',
      paneKey: makePaneKey('tab-remote-1', LEAF_REMOTE),
      worktreeId: options.worktree.id,
      title: 'Remote CLI',
      ptyId: 'pty-remote-1',
      surface: 'background' as const
    }))
  const focusLaunchedChatInHostWindow = options.focusLaunchedChatInHostWindow ?? vi.fn()
  const runtime = {
    parts: {
      host: {
        requireStore: () => ({
          getSettings: () => ({
            customAcpAgents: options.customAcpAgents ?? [],
            customCliAgents: options.customCliAgents ?? []
          }),
          getRepos: () => [],
          getFolderWorkspaces: () => [],
          getProjectGroups: () => [],
          getWorkspaceSession: () => null
        })
      },
      layout: {
        answerLayoutWrite: async <T>(run: () => Promise<T>) => ({ ...(await run()), frameSeq: 1 })
      },
      catalog: {
        showManagedWorktree: vi.fn(async () => options.worktree),
        resolveTerminalWorkspaceLaunchScope: vi.fn(async () => ({
          id: options.worktree.id,
          path: '/remote/app',
          connectionId: null,
          repo: null,
          folderWorkspace: null
        }))
      },
      orchestration: {
        resolveOrchestrationWorkerServer,
        callOrchestrationWorkerServer
      },
      queries: {
        terminalFocus: { revealPane }
      },
      tabEdits: {
        clientTabNavigation: { selectCreated }
      },
      launches: {
        createTerminal
      },
      chats: {
        focusLaunchedChatInHostWindow
      },
      ...(options.windowNotifier !== undefined
        ? { window: { windowNotifierFor: () => options.windowNotifier } }
        : {})
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only the parts custom agent launch reads.
  const context = {
    runtime,
    ...(options.clientKind ? { clientKind: options.clientKind } : {}),
    ...(options.caller ? { caller: options.caller } : {}),
    ...(options.signal ? { signal: options.signal } : {})
  } as unknown as RpcContext
  return {
    context,
    resolveOrchestrationWorkerServer,
    callOrchestrationWorkerServer,
    revealPane,
    selectCreated,
    createTerminal,
    focusLaunchedChatInHostWindow
  }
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

it('focuses mirrored tabs on the forwarding host for focused remote custom ACP and CLI launches and warns when no window reveals them', async () => {
  const acpCtx = makeContext({
    worktree: { id: 'repo-1::/remote/app', hostId: 'runtime:env-1' }
  })
  const acpFocused = await customAcpLaunch.handler(
    {
      agent: 'remote-acp',
      worktree: 'id:repo-1::/remote/app',
      presentation: 'focused'
    },
    acpCtx.context
  )
  expect(acpCtx.callOrchestrationWorkerServer).toHaveBeenCalledWith(
    'env-1',
    'customAcpAgent.launch',
    {
      agent: 'remote-acp',
      worktree: 'id:repo-1::/remote/app',
      presentation: 'background'
    },
    expect.any(Number),
    undefined,
    { expectedEnvironmentPairingRevision: 7 }
  )
  expect(acpCtx.revealPane).toHaveBeenCalledWith(
    {
      worktreeId: 'repo-1::/remote/app',
      tabId: 'agent-session:sess-remote-1',
      leafId: null,
      executionHostId: 'runtime:env-1'
    },
    { signal: expect.any(AbortSignal), timeoutMs: expect.any(Number) }
  )
  const acpRevealOpts: unknown = acpCtx.revealPane.mock.calls[0]?.[1]
  const timeoutMs =
    acpRevealOpts && typeof acpRevealOpts === 'object' && 'timeoutMs' in acpRevealOpts
      ? acpRevealOpts.timeoutMs
      : undefined
  expect(timeoutMs).toEqual(expect.any(Number))
  expect(Number(timeoutMs)).toBeGreaterThan(0)
  expect(Number(timeoutMs)).toBeLessThanOrEqual(9_000)
  expect(acpFocused.warning).toBeUndefined()

  const headlessAcpCtx = makeContext({
    worktree: { id: 'repo-1::/remote/app', hostId: 'runtime:env-1' },
    revealPane: vi.fn(async () => {
      throw new Error('renderer_unavailable')
    })
  })
  const acpUnfocused = await customAcpLaunch.handler(
    {
      agent: 'remote-acp',
      worktree: 'id:repo-1::/remote/app',
      presentation: 'focused'
    },
    headlessAcpCtx.context
  )
  expect(acpUnfocused.warning).toContain('sess-remote-1')
  expect(acpUnfocused.warning).toContain('focus')

  setSshHostServerStatus('box-1', { kind: 'managed', environmentId: 'env-ssh-1' })
  const cliCall = vi.fn(async () => ({
    terminal: {
      handle: 'term-ssh-1',
      tabId: 'tab-ssh-1',
      paneKey: makePaneKey('tab-ssh-1', LEAF_SSH),
      worktreeId: 'repo-1::/srv/app'
    },
    customAgentId: 'remote-cli',
    customAgentName: 'Remote CLI',
    warning:
      'Terminal term-ssh-1 is running, but no Orca window was available to focus it. Run `orca terminal switch --terminal term-ssh-1` to ask Orca to show it.\nprompt delayed'
  }))
  const cliCtx = makeContext({
    worktree: { id: 'repo-1::/srv/app', hostId: 'ssh:box-1' },
    callWorker: cliCall
  })
  const cliFocused = await customCliLaunch.handler(
    {
      agent: 'remote-cli',
      worktree: 'id:repo-1::/srv/app',
      presentation: 'focused'
    },
    cliCtx.context
  )
  expect(cliCall).toHaveBeenCalledWith(
    'env-ssh-1',
    'customCliAgent.launch',
    {
      agent: 'remote-cli',
      worktree: 'id:repo-1::/srv/app',
      presentation: 'background'
    },
    expect.any(Number),
    undefined,
    { expectedEnvironmentPairingRevision: 7 }
  )
  expect(cliCtx.revealPane).toHaveBeenCalledWith(
    {
      worktreeId: 'repo-1::/srv/app',
      tabId: 'tab-ssh-1',
      leafId: LEAF_SSH,
      executionHostId: 'runtime:env-ssh-1'
    },
    { signal: expect.any(AbortSignal), timeoutMs: expect.any(Number) }
  )
  expect(cliFocused.warning).toBe('prompt delayed')

  const unfocusedCliCtx = makeContext({
    worktree: { id: 'repo-1::/srv/app', hostId: 'ssh:box-1' },
    callWorker: cliCall,
    revealPane: vi.fn(async (target: Record<string, unknown>) => ({ ...target, navigated: false }))
  })
  const cliUnfocused = await customCliLaunch.handler(
    {
      agent: 'remote-cli',
      worktree: 'id:repo-1::/srv/app',
      presentation: 'focused'
    },
    unfocusedCliCtx.context
  )
  expect(cliUnfocused.warning).toBe(
    'prompt delayed\nTerminal term-ssh-1 is running, but no Orca window was available to focus it. Run `orca terminal switch --environment env-ssh-1 --terminal term-ssh-1` to ask Orca to show it.'
  )

  const abortController = new AbortController()
  let passedSignal: AbortSignal | undefined
  const abortedRevealCtx = makeContext({
    worktree: { id: 'repo-1::/remote/app', hostId: 'runtime:env-1' },
    signal: abortController.signal,
    revealPane: vi.fn((_target: unknown, opts?: { signal?: AbortSignal }) => {
      passedSignal = opts?.signal
      return new Promise(() => {
        abortController.abort()
      })
    })
  })
  const abortedAcp = await customAcpLaunch.handler(
    {
      agent: 'remote-acp',
      worktree: 'id:repo-1::/remote/app',
      presentation: 'focused'
    },
    abortedRevealCtx.context
  )
  expect(passedSignal?.aborted).toBe(true)
  expect(abortedAcp.warning).toContain('sess-remote-1')
})

it('selects focused custom ACP and CLI tabs for paired callers without moving the owning host window', async () => {
  structuredCreateMocks.prepare.mockResolvedValue({
    attachParams: { location: { workspaceId: 'repo-1::/remote/app' } },
    tab: { workspaceId: 'repo-1::/remote/app' }
  })
  structuredCreateMocks.commit.mockResolvedValue({
    ok: true,
    value: { sessionId: 'sess-paired-1', tabId: 'agent-session:sess-paired-1' }
  })

  const pairedAcpCtx = makeContext({
    worktree: { id: 'repo-1::/remote/app', hostId: 'runtime:env-1' },
    clientKind: 'runtime',
    caller: { kind: 'paired-device', deviceId: 'dev-1' },
    customAcpAgents: [{ id: 'remote-acp', name: 'Remote ACP', command: 'remote-acp', args: [] }]
  })
  const acpResult = await customAcpLaunch.handler(
    {
      agent: 'remote-acp',
      worktree: 'id:repo-1::/remote/app',
      presentation: 'focused'
    },
    pairedAcpCtx.context
  )
  expect(structuredCreateMocks.commit).toHaveBeenCalledWith(
    expect.objectContaining({ activate: false })
  )
  expect(pairedAcpCtx.focusLaunchedChatInHostWindow).not.toHaveBeenCalled()
  expect(pairedAcpCtx.selectCreated).toHaveBeenCalledWith(
    'repo-1::/remote/app',
    { sessionId: 'sess-paired-1' },
    'dev-1',
    { follow: true }
  )
  expect(acpResult.warning).toBeUndefined()

  const desktopAcpCtx = makeContext({
    worktree: { id: 'repo-1::/local/app' },
    caller: { kind: 'desktop' },
    customAcpAgents: [{ id: 'remote-acp', name: 'Remote ACP', command: 'remote-acp', args: [] }]
  })
  const desktopAcpResult = await customAcpLaunch.handler(
    {
      agent: 'remote-acp',
      worktree: 'id:repo-1::/local/app',
      presentation: 'focused'
    },
    desktopAcpCtx.context
  )
  expect(desktopAcpResult.warning).toBeUndefined()

  const headlessLocalAcpCtx = makeContext({
    worktree: { id: 'repo-1::/local/app' },
    customAcpAgents: [{ id: 'remote-acp', name: 'Remote ACP', command: 'remote-acp', args: [] }],
    windowNotifier: null
  })
  const headlessLocalAcpResult = await customAcpLaunch.handler(
    {
      agent: 'remote-acp',
      worktree: 'id:repo-1::/local/app',
      presentation: 'focused'
    },
    headlessLocalAcpCtx.context
  )
  expect(headlessLocalAcpResult.warning).toContain('sess-paired-1')
  expect(headlessLocalAcpCtx.focusLaunchedChatInHostWindow).not.toHaveBeenCalled()

  const pairedAcpUnpublished = makeContext({
    worktree: { id: 'repo-1::/remote/app', hostId: 'runtime:env-1' },
    clientKind: 'runtime',
    caller: { kind: 'paired-device', deviceId: 'dev-1' },
    customAcpAgents: [{ id: 'remote-acp', name: 'Remote ACP', command: 'remote-acp', args: [] }],
    selectCreated: vi.fn(async () => false)
  })
  const acpWarningResult = await customAcpLaunch.handler(
    {
      agent: 'remote-acp',
      worktree: 'id:repo-1::/remote/app',
      presentation: 'focused'
    },
    pairedAcpUnpublished.context
  )
  expect(acpWarningResult.warning).toContain('sess-paired-1')

  const pairedCliCtx = makeContext({
    worktree: { id: 'repo-1::/remote/app', hostId: 'runtime:env-1' },
    clientKind: 'runtime',
    caller: { kind: 'paired-device', deviceId: 'dev-1' },
    customCliAgents: [{ id: 'remote-cli', name: 'Remote CLI', command: 'remote-cli', args: [] }]
  })
  const cliResult = await customCliLaunch.handler(
    {
      agent: 'remote-cli',
      worktree: 'id:repo-1::/remote/app',
      presentation: 'focused'
    },
    pairedCliCtx.context
  )
  expect(pairedCliCtx.createTerminal).toHaveBeenCalledWith(
    'id:repo-1::/remote/app',
    expect.objectContaining({
      presentation: 'background',
      activate: false,
      surfaceOwner: false
    })
  )
  expect(pairedCliCtx.selectCreated).toHaveBeenCalledWith(
    'repo-1::/remote/app',
    { tabId: 'tab-remote-1', leafId: LEAF_REMOTE, stablePaneId: LEAF_REMOTE },
    'dev-1',
    { follow: true }
  )
  expect(cliResult.warning).toBeUndefined()

  const pairedCliUnpublished = makeContext({
    worktree: { id: 'repo-1::/remote/app', hostId: 'runtime:env-1' },
    clientKind: 'runtime',
    caller: { kind: 'paired-device', deviceId: 'dev-1' },
    customCliAgents: [{ id: 'remote-cli', name: 'Remote CLI', command: 'remote-cli', args: [] }],
    selectCreated: vi.fn(async () => false)
  })
  const cliWarningResult = await customCliLaunch.handler(
    {
      agent: 'remote-cli',
      worktree: 'id:repo-1::/remote/app',
      presentation: 'focused'
    },
    pairedCliUnpublished.context
  )
  expect(cliWarningResult.warning).toContain('term-remote-1')
})
