import { afterEach, expect, it, vi } from 'vitest'
import { printAccountSelection, type SelectionOutput } from './account-continuation'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'

const selection: SelectionOutput = {
  response: {
    id: 'select',
    ok: true,
    result: { accountId: 'b' },
    _meta: { runtimeId: 'host' }
  },
  text: 'selected b'
}

function context(call: (method: string) => Promise<unknown>): HandlerContext {
  return {
    flags: new Map(),
    cwd: '/workspace',
    json: true,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture only calls `call`.
    client: { call } as HandlerContext['client']
  }
}

function listed() {
  return {
    id: 'list',
    ok: true,
    result: {
      provider: 'codex',
      accountId: 'b',
      switchedAt: 1,
      accountLabel: 'B',
      action: 'offer',
      agents: [{ cutId: 'cut-1', eligible: true }]
    },
    _meta: { runtimeId: 'host' }
  }
}

afterEach(() => {
  process.exitCode = undefined
  vi.restoreAllMocks()
})

it('prints one JSON document for a successful continuation', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const call = vi.fn(async (method: string) => {
    if (method === 'accounts.usageLimitedAgents') {
      return listed()
    }
    return { id: 'continue', ok: true, result: listed().result, _meta: { runtimeId: 'host' } }
  })

  await printAccountSelection(context(call), selection, { provider: 'codex', accountId: 'b' })

  expect(log).toHaveBeenCalledTimes(1)
  expect(JSON.parse(String(log.mock.calls[0]![0]))).toMatchObject({
    result: {
      selection: { accountId: 'b' },
      continuation: { action: 'requested', requested: 1 }
    }
  })
})

it('reports a continuation error in the same JSON document after selecting', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const call = vi.fn(async (method: string) => {
    if (method === 'accounts.usageLimitedAgents') {
      return listed()
    }
    throw new RuntimeClientError('forbidden', 'not allowed')
  })

  await printAccountSelection(context(call), selection, { provider: 'codex', accountId: 'b' })

  expect(log).toHaveBeenCalledTimes(1)
  expect(JSON.parse(String(log.mock.calls[0]![0]))).toMatchObject({
    result: {
      selection: { accountId: 'b' },
      continuation: {
        error: {
          code: 'forbidden',
          message: 'Account selected, but continuation was not requested: not allowed'
        }
      }
    }
  })
  expect(process.exitCode).toBe(1)
})
