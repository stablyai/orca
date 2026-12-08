import { expect, it } from 'vitest'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { AgentStatusSubscriptions } from '../../../agent-status-events/agent-status-subscriptions'
import { OWNER_RPC_CALLER_SCOPE } from '../../callers/rpc-caller-scope'
import type { RpcDispatchStreamingOptions } from '../../dispatch/dispatcher-stream-options'
import { RpcDispatcher } from '../../dispatcher'
import { AGENT_STATUS_EVENT_METHODS } from './agent-status-events'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../shared/remote-runtime/cli-agent-caller-capability'

const owner = { callerScope: OWNER_RPC_CALLER_SCOPE, caller: { kind: 'local-cli' } } as const
const paired = {
  callerScope: { kind: 'runtime-paired', grants: [] },
  clientKind: 'runtime',
  pairedDeviceId: 'fixture-desktop',
  clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
} as const
const trueStatus = {
  type: 'agent.status.changed',
  payload: {
    workspaceId: 'repo::/workspace',
    terminalId: 'term_example',
    state: 'done',
    receivedAt: 17
  }
} as const

it('admits only owner-socket or paired CLI status reads and keeps subscriptions within the paired principal', async () => {
  const agentStatusEvents = new AgentStatusSubscriptions()
  const runtime = {
    getRuntimeId: () => 'fixture-runtime',
    agentStatusEvents
  } as unknown as OrcaRuntimeService
  const dispatcher = new RpcDispatcher({ runtime, methods: AGENT_STATUS_EVENT_METHODS })
  const call = (method: string, params: unknown, opts: RpcDispatchStreamingOptions) =>
    dispatcher.dispatch(
      { id: 'fixture', authToken: 'fixture-not-a-real-token', method, params },
      opts
    )
  const start = (opts: RpcDispatchStreamingOptions) => call('events.agentStatusStart', {}, opts)
  try {
    expect(await start(owner)).toMatchObject({
      ok: true,
      result: { subscriptionId: expect.any(String) }
    })
    const remote = await start(paired)
    expect(remote.ok).toBe(true)
    if (!remote.ok) {
      throw new Error(remote.error.message)
    }
    const { subscriptionId } = remote.result as { subscriptionId: string }
    agentStatusEvents.publish(trueStatus, 'repo::/workspace', null)
    expect(
      await call(
        'events.agentStatusRead',
        { subscriptionId },
        { ...paired, pairedDeviceId: 'other-desktop' }
      )
    ).toMatchObject({ ok: true, result: { kind: 'lost' } })
    expect(await call('events.agentStatusRead', { subscriptionId }, paired)).toMatchObject({
      ok: true,
      result: { kind: 'events', events: [trueStatus] }
    })
    const blocked: RpcDispatchStreamingOptions[] = [
      { ...owner, caller: { kind: 'desktop' } },
      { ...paired, clientCapabilities: [] },
      { ...paired, callerScope: { ...paired.callerScope, browser: true } },
      { ...paired, callerScope: { kind: 'mobile' }, clientKind: 'mobile' },
      {
        ...paired,
        callerScope: { kind: 'bot-share', botId: 'bot', accountId: 'teammate', workspaceTier: true }
      }
    ]
    for (const context of blocked) {
      expect(await start(context)).toMatchObject({ ok: false, error: { code: 'forbidden' } })
      expect(await call('events.agentStatusRead', { subscriptionId }, context)).toMatchObject({
        ok: false,
        error: { code: 'forbidden' }
      })
    }
  } finally {
    agentStatusEvents.clear()
  }
})
