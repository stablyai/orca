import { expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '#shared/remote-runtime/cli-agent-caller-capability'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { RpcDispatcher } from '../../../dispatcher'
import type { RpcDispatchStreamingOptions } from '../../../dispatch/dispatcher-stream-options'
import { JIRA_METHODS } from './jira'
import { noClientBrowserPages } from '../../../testing/no-client-browser-pages.test-fixtures'

const paired = { kind: 'runtime-paired', grants: [] } as const
const person = [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
const connectParams = {
  siteUrl: 'https://example.atlassian.net',
  email: 'user@example.com',
  apiToken: 'jira-token',
  authType: 'cloud'
}
const writes = [
  ['jira.connect', connectParams],
  ['jira.disconnect', { siteId: 'site-1' }],
  ['jira.selectSite', { siteId: 'site-1' }]
] as const
const refused: RpcDispatchStreamingOptions[] = [
  {
    callerScope: paired,
    pairedDeviceId: 'd1',
    clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
  },
  {
    callerScope: paired,
    pairedDeviceId: 'd1',
    clientCapabilities: [...person, CLI_AGENT_CALLER_CLIENT_CAPABILITY]
  }
]
const allowed: RpcDispatchStreamingOptions[] = [
  { callerScope: paired, pairedDeviceId: 'd1' },
  { callerScope: paired, pairedDeviceId: 'd1', clientCapabilities: person },
  {}
]

it('refuses Jira credential changes from a CLI over a pairing while leaving read-only testConnection open', async () => {
  const okViewer = async () => ({
    ok: true,
    viewer: { accountId: '1', displayName: 'T', email: null }
  })
  const runtime = {
    parts: {
      host: {
        getRuntimeId: () => 'runtime-test'
      },
      browser: noClientBrowserPages
    },
    jiraConnect: vi.fn(okViewer),
    jiraDisconnect: vi.fn(async () => undefined),
    jiraSelectSite: vi.fn(async () => ({ connected: true, viewer: null })),
    jiraTestConnection: vi.fn(okViewer)
  }
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher reads the runtime id; these handlers call only the stubbed methods.
    runtime: runtime as unknown as OrcaRuntimeService,
    methods: JIRA_METHODS
  })
  const call = (method: string, params: unknown, options: RpcDispatchStreamingOptions) =>
    dispatcher.dispatch({ id: '1', authToken: 'test', method, params }, options)
  const stored = () =>
    runtime.jiraConnect.mock.calls.length +
    runtime.jiraDisconnect.mock.calls.length +
    runtime.jiraSelectSite.mock.calls.length

  for (const options of refused) {
    for (const [method, params] of writes) {
      await expect(call(method, params, options), method).resolves.toMatchObject({
        ok: false,
        error: { code: 'invalid_argument' }
      })
    }
    // jira.testConnection is read-only and never modifies or clears stored tokens.
    await expect(call('jira.testConnection', { siteId: 'site-1' }, options)).resolves.toMatchObject(
      {
        ok: true
      }
    )
  }
  expect(stored()).toBe(0)

  for (const options of allowed) {
    for (const [method, params] of writes) {
      await expect(call(method, params, options), method).resolves.toMatchObject({ ok: true })
    }
  }
  await expect(
    call('jira.connect', connectParams, {
      callerScope: { kind: 'mobile' },
      pairedDeviceId: 'p1',
      clientKind: 'mobile'
    })
  ).resolves.toMatchObject({ ok: true })
  expect(stored()).toBe(10)
})
