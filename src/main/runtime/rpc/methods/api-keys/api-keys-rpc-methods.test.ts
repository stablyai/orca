import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../core'
import { setApiKeyAgentDepsLoader } from '../../../../api-keys/api-key-agent-host'
import { setup, VALUES } from '../../../../api-keys/api-key-agent.test-fixtures'
import { apiKeyGateway } from '../../../../api-keys/api-key-gateway'
import { API_KEYS_METHODS } from './api-keys-rpc-methods'

type Method = (typeof API_KEYS_METHODS)[number]
type MethodName = Method['name']

function method<N extends MethodName>(name: N): Extract<Method, { name: N }> {
  const found = API_KEYS_METHODS.find(
    (candidate): candidate is Extract<Method, { name: N }> => candidate.name === name
  )
  if (!found) {
    throw new Error(`no method ${name}`)
  }
  return found
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the methods read only these context members.
const context = {
  caller: { kind: 'desktop' },
  runtime: { bots: { enabled: () => false, list: () => [] } },
  pairedDeviceId: undefined
} as unknown as RpcContext

/** An API that sends back whatever it got in the key's header, as the worst case for scrubbing. */
const echoingFetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
  const got = [...new Headers(init?.headers).values()].join(' ')
  return new Response(JSON.stringify({ got }), { status: 200, headers: { 'x-got': got } })
})

beforeEach(() => {
  const { deps } = setup()
  deps.fetch = echoingFetch
  setApiKeyAgentDepsLoader(async () => deps)
})

afterEach(() => {
  setApiKeyAgentDepsLoader(null)
  apiKeyGateway().close()
})

describe('API keys RPC methods', () => {
  it('never answer with a value, from any method, even when the API echoes the key', async () => {
    let runId = 'A'.repeat(43)
    // A Record over every method name: a new method that is not added here fails typecheck.
    const calls: Record<MethodName, () => Promise<unknown>> = {
      'apiKeys.list': () => method('apiKeys.list').handler({}, context),
      'apiKeys.http': () =>
        method('apiKeys.http').handler(
          { key: 'ASK', url: 'https://api.svc.test/v1', method: 'GET', headers: [] },
          context
        ),
      'apiKeys.runStart': async () => {
        const start = await method('apiKeys.runStart').handler(
          { keys: ['ASK', 'ALLOW'], command: ['node', 'app.js'] },
          context
        )
        if (start.status === 'ok') {
          runId = start.runId
        }
        return start
      },
      'apiKeys.runRenew': () => method('apiKeys.runRenew').handler({ runId }, context),
      'apiKeys.runEnd': () => method('apiKeys.runEnd').handler({ runId }, context)
    }
    expect(Object.keys(calls).sort()).toEqual(API_KEYS_METHODS.map(({ name }) => name).sort())

    const answers: Record<string, unknown> = {}
    for (const [name, call] of Object.entries(calls)) {
      answers[name] = await call()
    }
    expect(echoingFetch).toHaveBeenCalledOnce()
    expect(answers).toMatchObject({
      'apiKeys.list': { status: 'ok' },
      'apiKeys.http': { status: 'ok', response: { headers: { 'x-got': '[redacted]' } } },
      'apiKeys.runStart': { status: 'ok' },
      'apiKeys.runRenew': { status: 'ok' },
      'apiKeys.runEnd': { status: 'ended' }
    })
    const text = JSON.stringify(answers)
    expect(Object.values(VALUES).filter((value) => text.includes(value))).toEqual([])
  })
})
