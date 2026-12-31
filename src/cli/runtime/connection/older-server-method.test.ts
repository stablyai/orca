import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  olderServerMethodFailure,
  olderServerMethodNotFoundMessage,
  trackServerVersion
} from './older-server-method'

const { resolveRemoteConnection, sendWebSocketRequest, sendWebSocketRequestWithStatusPreflight } =
  vi.hoisted(() => ({
    resolveRemoteConnection: vi.fn(),
    sendWebSocketRequest: vi.fn(),
    sendWebSocketRequestWithStatusPreflight: vi.fn()
  }))

vi.mock('../pairing/runtime-remote-pairing', () => ({ resolveRemoteConnection }))
vi.mock('./websocket-transport', () => ({
  sendWebSocketRequest,
  sendWebSocketRequestWithStatusPreflight
}))
vi.mock('../../cli-version', () => ({ readOrcaCliVersion: () => '1.4.329' }))

const { RuntimeClient } = await import('../client')

const SERVER_VERSION = '1.4.258'
const CLIENT_VERSION = '1.4.329'

function statusResponse(appVersion: string | undefined) {
  return {
    id: 'status',
    ok: true,
    result: {
      runtimeId: 'rt-old',
      graphStatus: 'ready',
      runtimeProtocolVersion: 3,
      minCompatibleRuntimeClientVersion: 2,
      ...(appVersion === undefined ? {} : { appVersion })
    },
    _meta: { runtimeId: 'rt-old' }
  }
}

function methodNotFound(method: string) {
  return {
    id: 'call',
    ok: false,
    error: { code: 'method_not_found', message: `Unknown method: ${method}` },
    _meta: { runtimeId: 'rt-old' }
  }
}

function pairedClient(): InstanceType<typeof RuntimeClient> {
  return new RuntimeClient('/unused-user-data', 1_000, 'pairing-code', null)
}

function recordStatusVersion(client: object, appVersion: string | undefined) {
  const gate = { noteVerifiedStatus: vi.fn() }
  trackServerVersion(client, gate)
  gate.noteVerifiedStatus(statusResponse(appVersion).result as never)
  return gate
}

beforeEach(() => {
  resolveRemoteConnection.mockResolvedValue({
    endpoint: 'wss://example.invalid',
    hostPublicKeyB64: 'host-key',
    credential: { kind: 'token', deviceToken: 'device-token' }
  })
  sendWebSocketRequest.mockReset()
  sendWebSocketRequestWithStatusPreflight.mockReset()
})

describe('olderServerMethodNotFoundMessage', () => {
  it('names both versions and the missing method when the server is older', () => {
    const message = olderServerMethodNotFoundMessage({
      method: 'bots.roster',
      serverVersion: SERVER_VERSION,
      clientVersion: CLIENT_VERSION
    })
    expect(message).toContain(`runs ${SERVER_VERSION}`)
    expect(message).toContain(`older than this CLI (${CLIENT_VERSION})`)
    expect(message).toContain('`bots.roster`')
    expect(message).toContain('Update Orca on that server')
  })

  it('never calls a newer, equal or unreadable version older', () => {
    for (const [serverVersion, clientVersion] of [
      ['1.4.330', CLIENT_VERSION],
      [CLIENT_VERSION, CLIENT_VERSION],
      ['not-a-version', CLIENT_VERSION],
      [undefined, CLIENT_VERSION],
      [SERVER_VERSION, null]
    ] as const) {
      expect(
        olderServerMethodNotFoundMessage({ method: 'bots.roster', serverVersion, clientVersion })
      ).toBeNull()
    }
  })
})

describe('trackServerVersion', () => {
  it('records the verified version and still runs the gate check', () => {
    const client = {}
    const status = statusResponse(SERVER_VERSION).result
    const original = vi.fn()
    const gate = { noteVerifiedStatus: original }
    trackServerVersion(client, gate)
    gate.noteVerifiedStatus(status as never)
    expect(original).toHaveBeenCalledWith(status)
    expect(
      olderServerMethodFailure(client, methodNotFound('bots.roster'), 'bots.roster').message
    ).toContain(`runs ${SERVER_VERSION}`)
  })

  it('clears the recorded version when a later verified status has none', () => {
    const client = {}
    const gate = { noteVerifiedStatus: vi.fn() }
    trackServerVersion(client, gate)
    gate.noteVerifiedStatus(statusResponse(SERVER_VERSION).result as never)
    gate.noteVerifiedStatus(statusResponse(undefined).result as never)
    const error = olderServerMethodFailure(client, methodNotFound('bots.roster'), 'bots.roster')
    expect(error.code).toBe('method_not_found')
    expect(error.message).toBe('Unknown method: bots.roster')
  })

  it('wraps a gate only once', () => {
    const client = {}
    const status = statusResponse(SERVER_VERSION).result
    const gate = { noteVerifiedStatus: vi.fn() }
    trackServerVersion(client, gate)
    const wrapped = gate.noteVerifiedStatus
    trackServerVersion(client, gate)
    expect(gate.noteVerifiedStatus).toBe(wrapped)
    gate.noteVerifiedStatus(status as never)
    expect(
      olderServerMethodFailure(client, methodNotFound('bots.roster'), 'bots.roster').message
    ).toContain(`runs ${SERVER_VERSION}`)
  })
})

describe('olderServerMethodFailure', () => {
  const response = methodNotFound('bots.roster')

  it('keeps method_not_found and the original data when the verified server is older', () => {
    const client = {}
    recordStatusVersion(client, SERVER_VERSION)
    const error = olderServerMethodFailure(client, response, 'bots.roster')
    expect(error.code).toBe('method_not_found')
    expect(error.message).toContain(`runs ${SERVER_VERSION}`)
    expect(error.message).toContain('`bots.roster`')
    expect(error.response.error.code).toBe('method_not_found')
  })

  it('keeps the raw error when no version was verified or the error is something else', () => {
    const otherError = { ...response, error: { code: 'invalid_argument', message: 'bad' } }
    const olderClient = {}
    recordStatusVersion(olderClient, SERVER_VERSION)
    for (const [client, errorResponse, method] of [
      [{}, response, 'bots.roster'],
      [olderClient, otherError, 'bots.roster'],
      [olderClient, response, 'status.get']
    ] as const) {
      const error = olderServerMethodFailure(client, errorResponse, method)
      expect(error.code).toBe(errorResponse.error.code)
      expect(error.message).toBe(errorResponse.error.message)
    }
  })

  it('keeps the raw error when the verified server is equal, newer or has no version', () => {
    for (const serverVersion of [CLIENT_VERSION, '1.4.400', undefined, 'not-a-version']) {
      const client = {}
      recordStatusVersion(client, serverVersion)
      const error = olderServerMethodFailure(client, response, 'bots.roster')
      expect(error.code).toBe('method_not_found')
      expect(error.message).toBe('Unknown method: bots.roster')
    }
  })
})

describe('RuntimeClient against an older paired server', () => {
  it('explains method_not_found from the verified status without another request', async () => {
    sendWebSocketRequestWithStatusPreflight.mockImplementation(
      async (_connection, method, _params, _timeout, validateStatus) => {
        validateStatus(statusResponse(SERVER_VERSION))
        return methodNotFound(method)
      }
    )

    const rejection = await pairedClient()
      .call('bots.roster', {})
      .catch((error: unknown) => error as Error)
    expect(rejection).toMatchObject({ code: 'method_not_found' })
    expect(rejection.message).toContain(`runs ${SERVER_VERSION}`)
    expect(rejection.message).toContain(`older than this CLI (${CLIENT_VERSION})`)
    expect(rejection.message).toContain('`bots.roster`')
    expect(rejection.message).toContain('Update Orca on that server')
    expect(sendWebSocketRequest).not.toHaveBeenCalled()
  })

  it('leaves the raw error on an equal-version server', async () => {
    sendWebSocketRequestWithStatusPreflight.mockImplementation(
      async (_connection, method, _params, _timeout, validateStatus) => {
        validateStatus(statusResponse(CLIENT_VERSION))
        return methodNotFound(method)
      }
    )

    await expect(pairedClient().call('bots.roster', {})).rejects.toMatchObject({
      code: 'method_not_found',
      message: 'Unknown method: bots.roster'
    })
    expect(sendWebSocketRequest).not.toHaveBeenCalled()
  })

  it('makes no extra status call when the command works', async () => {
    sendWebSocketRequestWithStatusPreflight.mockImplementation(
      async (_connection, _method, _params, _timeout, validateStatus) => {
        validateStatus(statusResponse(SERVER_VERSION))
        return { id: 'ok', ok: true, result: { bots: [] }, _meta: { runtimeId: 'rt-old' } }
      }
    )

    await expect(pairedClient().call('bots.roster', {})).resolves.toMatchObject({
      ok: true,
      result: { bots: [] }
    })
    expect(sendWebSocketRequest).not.toHaveBeenCalled()
  })
})
