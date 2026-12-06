// @orca-isolated-worker -- Suite hooks own the temporary SQL worker bundle.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_PROMPT_CARRY_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { createStructuredAgentSessionOperationId } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore
} from '../../../agent-session/records/agent-session-record-store-test-harness'
import { RpcDispatcher } from '../../dispatcher'
import { createOrchestrationRpcHarness } from '../orchestration/rpc-test-harness'
import { AGENT_LAUNCH_METHODS } from './agent-launch'

const h = createOrchestrationRpcHarness()
let directory: string | undefined

afterEach(async () => {
  await closeTestAgentSessionRecordStores()
  h.cleanup()
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
    directory = undefined
  }
  vi.restoreAllMocks()
})

const FULL_CAPABILITIES = [
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_PROMPT_CARRY_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY
]

it('replays caller-chosen --operation-id through agent.launchReplay once and refuses hosts without replay support', async () => {
  directory = mkdtempSync(join(tmpdir(), 'orca-agent-launch-opid-'))
  const store = await openTestAgentSessionRecordStore(directory)
  const state = h.setup(false, null, join(directory, 'orchestration.sqlite'))
  let createTerminalCalls = 0

  vi.spyOn(state.runtime, 'openAgentSessionRecordStore').mockResolvedValue(store)
  vi.spyOn(state.runtime, 'openedAgentSessionRecordStore').mockReturnValue(store)
  vi.spyOn(state.runtime, 'showTerminalWorkspaceLaunchScope').mockResolvedValue({
    id: 'wt-1',
    path: directory,
    connectionId: null,
    repo: null,
    folderWorkspace: null
  })
  const stubStore = {
    getSettings: () => ({ nativeChatProviders: {}, disabledTuiAgents: [] })
  }
  vi.spyOn(state.runtime, 'requireStore').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch preflight reads only settings from the config store.
    stubStore as never
  )
  vi.spyOn(state.runtime, 'canPublishAgentLaunchTab').mockReturnValue(false)
  vi.spyOn(state.runtime, 'createTerminal').mockImplementation(async () => {
    createTerminalCalls += 1
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal spawn returns only handle and paneKey for launch outcome recording.
    return { handle: 'term_1', paneKey: 'tab_1:leaf_1' } as never
  })
  vi.spyOn(state.runtime, 'getTerminalHandleForPaneKey').mockReturnValue('term_1')
  vi.spyOn(state.runtime, 'isTerminalLaunchStarting').mockReturnValue(false)
  vi.spyOn(state.runtime, 'isTerminalRunningAgent').mockResolvedValue(false)

  const cliRuntimeTypesPath = '../../../../../cli/runtime/connection/types'
  const { RuntimeRpcFailureError } = await import(cliRuntimeTypesPath)
  let dispatcher = new RpcDispatcher({ runtime: state.runtime, methods: AGENT_LAUNCH_METHODS })
  const calledMethods: string[] = []
  let rpcSeq = 0
  const client = {
    call: async (method: string, params?: unknown) => {
      calledMethods.push(method)
      const response = await dispatcher.dispatch({
        id: `rpc-${++rpcSeq}`,
        authToken: 'test-token',
        method,
        params
      })
      if (!response.ok) {
        throw new RuntimeRpcFailureError(response)
      }
      return response
    }
  }

  const cliAgentLaunchRequestPath = '../../../../../cli/agents/agent-launch-request'
  const { readCliAgentLaunch, callAgentLaunch } = await import(cliAgentLaunchRequestPath)

  const callerOperationId = createStructuredAgentSessionOperationId(
    () => '01234567-89ab-cdef-0123-456789abcdef'
  )
  const launch = readCliAgentLaunch(
    new Map<string, string | boolean>([
      ['surface', 'terminal'],
      ['operation-id', callerOperationId]
    ]),
    'codex',
    { createsWorktree: false }
  )
  const request = {
    target: { kind: 'existing' as const, worktree: 'id:wt-1' },
    presentation: 'background' as const
  }

  const first = await callAgentLaunch(client, launch, request, FULL_CAPABILITIES)
  const second = await callAgentLaunch(client, launch, request, FULL_CAPABILITIES)

  expect(calledMethods).toEqual(['agent.launchReplay', 'agent.launchReplay'])
  expect(createTerminalCalls).toBe(1)
  expect(first.result.operationId).toBe(callerOperationId)
  expect(first.result.outcome).toEqual({
    kind: 'terminal',
    handle: 'term_1',
    paneKey: 'tab_1:leaf_1'
  })
  expect(second.result).toEqual(first.result)

  await expect(
    callAgentLaunch(
      client,
      launch,
      request,
      FULL_CAPABILITIES.filter((cap) => cap !== AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY)
    )
  ).rejects.toMatchObject({ code: 'incompatible_runtime' })
  expect(calledMethods).toHaveLength(2)

  dispatcher = new RpcDispatcher({ runtime: state.runtime, methods: [] })
  const rawArgs = [
    'agent',
    'launch',
    'codex',
    '--surface',
    'terminal',
    '--operation-id',
    callerOperationId
  ]
  await expect(
    callAgentLaunch(client, launch, request, FULL_CAPABILITIES, rawArgs)
  ).rejects.toMatchObject({
    code: 'agent_session_operation_unknown',
    data: {
      launchOutcome: 'unknown',
      operationId: callerOperationId,
      recoveryCommand: [
        expect.any(String),
        'agent',
        'launch',
        'codex',
        '--surface',
        'terminal',
        '--retry-launch',
        callerOperationId
      ]
    }
  })
  expect(calledMethods).toEqual(['agent.launchReplay', 'agent.launchReplay', 'agent.launchReplay'])
})
