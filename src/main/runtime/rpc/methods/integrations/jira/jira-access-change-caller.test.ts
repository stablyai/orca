import { expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../../shared/remote-runtime/cli-agent-caller-capability'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { RpcDispatcher } from '../../../dispatcher'
import type { RpcDispatchStreamingOptions } from '../../../dispatch/dispatcher-stream-options'
import { JIRA_METHODS } from './jira'

const paired = { kind: 'runtime-paired', grants: [] } as const
const person = [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
const writes = [
  [
    'jira.connect',
    {
      siteUrl: 'https://example.atlassian.net',
      email: 'user@example.com',
      apiToken: 'jira-token',
      authType: 'cloud'
    }
  ],
  ['jira.disconnect', { siteId: 'site-1' }],
  ['jira.selectSite', { siteId: 'site-1' }]
] as const
const refused: Record<string, RpcDispatchStreamingOptions> = {
  'the orca CLI over a pairing': {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
  },
  'the orca CLI over a pairing, also claiming a person': {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: [...person, CLI_AGENT_CALLER_CLIENT_CAPABILITY]
  }
}
const allowed: Record<string, RpcDispatchStreamingOptions> = {
  'an older paired desktop app that declares nothing': {
    callerScope: paired,
    pairedDeviceId: 'desktop-1'
  },
  'a person at a paired desktop app': {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: person
  },
  "this host's own orca CLI": {}
}

it('refuses Jira credential changes from a CLI over a pairing while leaving read-only testConnection open', async () => {
  const runtime = {
    getRuntimeId: () => 'runtime-test',
    jiraConnect: vi.fn(async () => ({
      ok: true,
      viewer: { accountId: '1', displayName: 'Test', email: null }
    })),
    jiraDisconnect: vi.fn(async () => undefined),
    jiraSelectSite: vi.fn(async () => ({ connected: true, viewer: null })),
    jiraTestConnection: vi.fn(async () => ({
      ok: true,
      viewer: { accountId: '1', displayName: 'Test', email: null }
    }))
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

  for (const [who, options] of Object.entries(refused)) {
    for (const [method, params] of writes) {
      await expect(
        call(method, params, options),
        `${who} calling ${method}`
      ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    }
    // jira.testConnection is read-only and never modifies or clears stored tokens.
    await expect(
      call('jira.testConnection', { siteId: 'site-1' }, options),
      `${who} calling jira.testConnection`
    ).resolves.toMatchObject({ ok: true })
  }
  expect(stored()).toBe(0)

  for (const [who, options] of Object.entries(allowed)) {
    for (const [method, params] of writes) {
      await expect(
        call(method, params, options),
        `${who} calling ${method}`
      ).resolves.toMatchObject({ ok: true })
    }
  }
  // A phone's setup sheet may connect Jira; its method allowlist carries no removal.
  await expect(
    call('jira.connect', writes[0][1], {
      callerScope: { kind: 'mobile' },
      pairedDeviceId: 'phone-1',
      clientKind: 'mobile'
    })
  ).resolves.toMatchObject({ ok: true })
  expect(stored()).toBe(10)
})
