import { expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../../shared/remote-runtime/cli-agent-caller-capability'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { RpcDispatcher } from '../../../dispatcher'
import type { RpcDispatchStreamingOptions } from '../../../dispatch/dispatcher-stream-options'
import { NOTION_METHODS } from './notion'

const paired = { kind: 'runtime-paired', grants: [] } as const
const writes = [
  ['notion.connect', { token: 'notion-token' }],
  ['notion.disconnect', undefined]
] as const
const agent: RpcDispatchStreamingOptions = {
  callerScope: paired,
  pairedDeviceId: 'd1',
  clientCapabilities: [
    ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY,
    CLI_AGENT_CALLER_CLIENT_CAPABILITY
  ]
}
const person: RpcDispatchStreamingOptions = { callerScope: paired, pairedDeviceId: 'd1' }

it('refuses Notion credential changes from an agent CLI over a pairing', async () => {
  const runtime = {
    getRuntimeId: () => 'runtime-test',
    notionConnect: vi.fn(async () => ({ ok: true })),
    notionDisconnect: vi.fn(async () => undefined)
  }
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher reads the runtime id; these handlers call only the stubbed methods.
    runtime: runtime as unknown as OrcaRuntimeService,
    methods: NOTION_METHODS
  })
  const call = (method: string, params: unknown, options: RpcDispatchStreamingOptions) =>
    dispatcher.dispatch({ id: '1', authToken: 'test', method, params }, options)

  for (const [method, params] of writes) {
    await expect(call(method, params, agent), method).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
  }
  expect(runtime.notionConnect).not.toHaveBeenCalled()
  expect(runtime.notionDisconnect).not.toHaveBeenCalled()

  for (const [method, params] of writes) {
    await expect(call(method, params, person), method).resolves.toMatchObject({ ok: true })
  }
})
