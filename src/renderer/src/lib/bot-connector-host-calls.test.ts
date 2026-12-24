// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'

const host = vi.hoisted(
  (): {
    capabilities: string[]
    connected: boolean
    refusals: Record<string, string>
    asked: string[]
  } => ({ capabilities: [], connected: true, refusals: {}, asked: [] })
)
vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  ensureRuntimeEnvironmentCompatible: async () => ({
    runtimeId: 'server',
    capabilities: host.capabilities
  })
}))
vi.mock('@/runtime/rpc/environment-revisions/runtime-environment-revision', () => ({
  captureRuntimeEnvironmentRequestRevision: () => undefined
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-environment-call', () => ({
  callRuntimeEnvironmentWithRevision: async ({ environmentId }: { environmentId: string }) => {
    host.connected = false
    host.asked.push(environmentId)
    const code = host.refusals[environmentId]
    if (code) {
      return { ok: false, error: { code, message: code } }
    }
    return { ok: true, result: { ok: true, value: undefined } }
  }
}))

import { botSlackCalls } from './bot-connector-host-calls'
import { slackGrantCalls } from './slack-grant-calls'

beforeEach(() => {
  host.capabilities = []
  host.connected = true
  host.refusals = {}
  host.asked = []
})

it('keeps a missing workspace from reaching an older paired host’s unscoped removal', async () => {
  const result = await botSlackCalls('runtime:server').remove(
    { botId: 'bot-1', teamId: 'T2' },
    true
  )
  expect(result.ok).toBe(false)
  expect(host.connected).toBe(true)
})

it('removes a missing workspace through a host that checks the selected workspace', async () => {
  host.capabilities = ['bots.slack.scoped-remove.v1']
  const result = await botSlackCalls('runtime:server').remove(
    { botId: 'bot-1', teamId: 'T2' },
    true
  )
  expect(result.ok).toBe(true)
  expect(host.connected).toBe(false)
})

it('keeps the existing removal path for a workspace an older host already identifies', async () => {
  const result = await botSlackCalls('runtime:server').remove({ botId: 'bot-1', teamId: 'T1' })
  expect(result.ok).toBe(true)
  expect(host.connected).toBe(false)
})

it('sends a single-use Slack token past servers with bots off, and never past any other failure', async () => {
  const servers = ['runtime:a', 'runtime:b', 'runtime:c'] as const
  host.refusals = { a: 'bots_disabled' }
  const saved = await slackGrantCalls(servers).save({ refreshToken: 'xoxe-1' })
  expect(saved).toMatchObject({ hostId: 'runtime:b', result: { ok: true } })
  expect(host.asked).toEqual(['a', 'b'])

  host.asked = []
  host.refusals = { a: 'bots_disabled', b: 'runtime_timeout' }
  const lost = await slackGrantCalls(servers).save({ refreshToken: 'xoxe-2' })
  expect(lost).toMatchObject({ hostId: 'runtime:b', result: { ok: false } })
  expect(host.asked).toEqual(['a', 'b'])
})
