import { expect, it } from 'vitest'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '#shared/agent-session/identity/orca-session-address'
import { InvalidArgumentError, type RpcContext } from '../core'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { CancelParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import { desktopRuntimeDispatchOptions } from '../../../ipc/runtime-client/desktop-renderer-runtime-capabilities'
import { backgroundTaskSubscriberProjection } from './structured-sessions/history/structured-agent-session-background-task-capability'
import { STRUCTURED_AGENT_SESSION_CANCEL_METHOD as cancel } from './structured-agent-session-cancel-method'

const envelope = {
  sessionId: '00000000-0000-4000-8000-000000000001',
  clientOperationId: 'stop',
  expectedRuntimeFence: 1,
  payloadFingerprint: '0'.repeat(64)
}
const reviewed = CancelParams.parse({
  envelope,
  turnId: 'queued-switch',
  scope: 'background-tasks',
  endForSwitch: {
    runtimeFence: 1,
    sourceGeneration: 'source',
    messageId: 'message',
    bodyFingerprint: '1'.repeat(64),
    targetAgent: 'codex',
    commands: [
      {
        providerId: 'watch',
        childWorkId: 'child',
        invocation: { invocationId: 'run', generation: 1 }
      }
    ]
  }
})

it('requires desktop consent to end the agent without restricting ordinary Stop', async () => {
  expect(CancelParams.safeParse({ ...reviewed, canEndForSwitch: true }).success).toBe(false)
  const desktop = desktopRuntimeDispatchOptions('window', new AbortController().signal, cancel.name)
  const paired = {
    caller: { kind: 'paired-device', deviceId: 'pair' },
    callerScope: { kind: 'runtime-paired', grants: [] },
    clientKind: 'runtime',
    clientCapabilities: [
      STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
      ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY
    ]
  } as const
  const id = createOrcaSessionId(() => envelope.sessionId)
  const agent = { ...paired, caller: { ...paired.caller, agent: true } } as const
  function context(input: Omit<RpcContext, 'runtime'>): RpcContext {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no host is installed and the sample is not a bot group.
    return input as RpcContext
  }
  const roster = {
    state: 'monitoring',
    supportsTaskStop: true,
    switchGeneration: 'source'
  } as const
  const visible = (ctx: RpcContext) => {
    const project = backgroundTaskSubscriberProjection(ctx)
    return project ? project(roster) : roster
  }
  for (const caller of [
    agent,
    {
      ...paired,
      orchestrationCaller: {
        address: formatOrcaSessionAddress(id),
        orcaSessionId: id,
        sessionId: id,
        workspaceId: 'workspace',
        terminalHandle: null,
        paneKey: null
      }
    },
    { clientKind: 'runtime', clientCapabilities: paired.clientCapabilities },
    { ...paired, clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY] },
    { ...paired, callerScope: { ...paired.callerScope, browser: true } },
    { ...paired, callerScope: { kind: 'bot-share', accountId: 'person', botId: 'bot' } },
    { ...paired, clientKind: 'mobile', callerScope: { kind: 'mobile' } },
    { ...desktop, caller: { kind: 'local-cli' } },
    { ...desktop, plugin: { key: 'plugin', name: 'Plugin' } }
  ] satisfies Omit<RpcContext, 'runtime'>[]) {
    expect(visible(context(caller))).toEqual({ state: 'monitoring', supportsTaskStop: true })
    await expect(cancel.handler(reviewed, context(caller))).rejects.toThrow(InvalidArgumentError)
  }
  // Authorized calls reach normal host lookup, including ordinary Stop from the same paired agent.
  expect(
    visible(context(desktopRuntimeDispatchOptions('window', new AbortController().signal)))
  ).toEqual(roster)
  for (const caller of [desktop, paired]) {
    expect(visible(context(caller))).toEqual(roster)
    await expect(cancel.handler(reviewed, context(caller))).rejects.toThrow(
      'structured_agent_session_unsupported'
    )
  }
  await expect(cancel.handler({ envelope }, context(agent))).rejects.toThrow(
    'structured_agent_session_unsupported'
  )
})
