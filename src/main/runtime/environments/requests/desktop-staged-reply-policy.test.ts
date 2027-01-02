import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  setRemoteRuntimeOneLink,
  clearRemoteRuntimeOneLink
} from '#shared/remote-runtime/control/remote-runtime-one-link'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import type {
  SharedControlRawRequest,
  SharedControlRequestHandler
} from '#shared/remote-runtime/control/remote-runtime-shared-control-types'
import type { PairedRuntimeConnection } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import * as staged from '#shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { remoteOutcomesEventSchemas } from '#shared/telemetry/schemas/telemetry-remote-outcomes-event-schemas'
import type { RpcRequest } from '../../rpc/core'
import { errorResponse, successResponse } from '../../rpc/responses/rpc-response'
import { limitRuntimeRpcReplySize } from '../../rpc/server/runtime-rpc-reply-size-limit'
import { RuntimeRpcStagedReplies } from '../../rpc/server/runtime-rpc-staged-replies'
import { sharedControlEnvironmentPolicy } from '../connections/runtime-environment-shared-control-policy'

const telemetryMocks = vi.hoisted(() => ({ recordRemoteOutcome: vi.fn(() => true) }))
const socketMocks = vi.hoisted(() => ({ sendOnSocket: vi.fn() }))

vi.mock('../../../telemetry/remote-outcome-rollup', () => ({
  recordRemoteOutcome: telemetryMocks.recordRemoteOutcome
}))
vi.mock('#shared/remote-runtime/requests/remote-runtime-request-own-socket', () => ({
  sendRemoteRuntimeRequestOnOwnSocket: socketMocks.sendOnSocket
}))

import {
  desktopDedicatedCapabilitiesForMethod,
  createDesktopSharedControlRequestHandler,
  sendDesktopOneShotRequest
} from './desktop-staged-reply-policy'

const META = { runtimeId: 'rt-1' }
const handleDesktopSharedControlRequest: SharedControlRequestHandler = (...args) =>
  createDesktopSharedControlRequestHandler()(...args)
const CONN: PairedRuntimeConnection = {
  endpoint: 'ws://127.0.0.1:1',
  hostPublicKeyB64: 'pk',
  credential: { kind: 'token', deviceToken: 'tok' }
}

function makeLargePayload(targetBytes: number): { id: string; text: string } {
  const unit = `${'a'.repeat(1023)}😀`
  const prefix = `${'x'.repeat(staged.RUNTIME_RPC_STAGED_REPLY_PART_CHARS - 1)}🚀`
  const restCount = Math.max(1, Math.ceil((targetBytes - prefix.length) / unit.length))
  return { id: 'item-1', text: prefix + unit.repeat(restCount) }
}

function makeRaw(
  fn: (...args: Parameters<SharedControlRawRequest>) => Promise<RuntimeRpcResponse<unknown>>
): SharedControlRawRequest {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub returns dynamically typed RPC responses matching caller TResult.
  return fn as SharedControlRawRequest
}

function createRealStagingServer(payloadForMethod: (method: string) => unknown) {
  const replies = new RuntimeRpcStagedReplies(() => META.runtimeId)
  const calls: {
    method: string
    params: unknown
    envelope: unknown
    caps?: readonly RuntimeCapability[]
    idlePassive?: boolean
  }[] = []
  let inFlightParts = 0
  let maxInFlightParts = 0

  async function dispatch(
    method: string,
    params: unknown,
    envelope: unknown,
    caps?: readonly RuntimeCapability[],
    idlePassive?: boolean,
    beforePart?: () => Promise<void> | void
  ): Promise<RuntimeRpcResponse<unknown>> {
    calls.push({ method, params, envelope, caps, idlePassive })
    const isPart = method === staged.RUNTIME_RPC_READ_STAGED_REPLY_METHOD
    if (isPart) {
      inFlightParts += 1
      maxInFlightParts = Math.max(maxInFlightParts, inFlightParts)
      await beforePart?.()
    }
    try {
      const request: RpcRequest = { id: `req-${calls.length}`, authToken: '', method, params }
      let text = ''
      const reply = (r: string) => {
        text = r
      }
      const admitted = replies.admit(request, JSON.stringify(request), 'desktop-1', reply)
      if (admitted) {
        limitRuntimeRpcReplySize(
          admitted.request.id,
          reply,
          (id, code, message) => errorResponse(id, META, code, message),
          admitted.stager(caps, false, undefined, { readyState: 1 })
        )(
          JSON.stringify(
            successResponse(admitted.request.id, META, payloadForMethod(admitted.request.method))
          )
        )
      }
      return JSON.parse(text)
    } finally {
      if (isPart) {
        inFlightParts -= 1
      }
    }
  }

  return { replies, calls, dispatch, maxInFlightParts: () => maxInFlightParts }
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('desktop staged reply policy', () => {
  it('keeps rpc.staged-reply.v1 off unrelated dedicated and mixed sockets', () => {
    expect(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES).not.toContain(
      staged.RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
    )
    expect(desktopDedicatedCapabilitiesForMethod('bots.items.owner.show')).toContain(
      staged.RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
    )
    expect(desktopDedicatedCapabilitiesForMethod('bots.items.owner.list')).toContain(
      staged.RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
    )
    expect(desktopDedicatedCapabilitiesForMethod('status.get')).not.toContain(
      staged.RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
    )
    const policy = sharedControlEnvironmentPolicy('env-1', 'pk-1')
    expect(policy.clientCapabilities).not.toContain(
      staged.RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
    )
    expect(policy.handleRequest).toBeTypeOf('function')
  })

  it('preserves shared-host base capabilities on dedicated one-shot sockets', async () => {
    const sharedCaps = [
      ...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
      BOTS_SHARE_WORKSPACES_CAPABILITY
    ] as const
    expect(desktopDedicatedCapabilitiesForMethod('bots.items.owner.show', sharedCaps)).toEqual([
      ...sharedCaps,
      staged.RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
    ])
    expect(desktopDedicatedCapabilitiesForMethod('workspaces.list', sharedCaps)).toBe(sharedCaps)

    const large = makeLargePayload(5 * 1024 * 1024)
    const server = createRealStagingServer(() => large)
    socketMocks.sendOnSocket.mockImplementation((_conn, method, params, _t, env, _v, _s, caps) =>
      server.dispatch(method, params, env, caps)
    )
    const res = await sendDesktopOneShotRequest(
      CONN,
      { method: 'bots.items.owner.show', params: { id: '1' }, timeoutMs: 15_000 },
      undefined,
      sharedCaps
    )
    expect(res).toEqual({ id: 'req-1', ok: true, result: large, _meta: META })
    expect(server.calls[0]?.caps).toEqual([
      ...sharedCaps,
      staged.RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
    ])
    expect(server.calls[1]?.caps).toEqual([...sharedCaps])
  })

  it('keeps small <= 4 MiB calls at 0 extra RPCs and records no staged telemetry', async () => {
    const small = { id: 'item-1', text: 's'.repeat(512 * 1024) }
    const server = createRealStagingServer(() => small)
    const raw = makeRaw((method, params, _t, env, _sig, send) => {
      send?.beforeSend?.()
      send?.onDispatched?.()
      return server.dispatch(method, params, env, undefined, send?.idlePassive)
    })
    const res = await handleDesktopSharedControlRequest(
      raw,
      () => () => {},
      'bots.items.owner.show',
      { id: '1' },
      15_000
    )
    expect(res).toEqual({ id: 'req-1', ok: true, result: small, _meta: META })
    expect(server.calls).toHaveLength(1)
    expect(telemetryMocks.recordRemoteOutcome).not.toHaveBeenCalled()
  })

  it.each(['bots.items.owner.show', 'bots.items.owner.list'] as const)(
    'stages and reassembles 5 MiB Unicode-safe %s on direct shared control with <= 2 parallel parts and last-part release',
    async (method) => {
      const large = makeLargePayload(5 * 1024 * 1024)
      const server = createRealStagingServer(() => large)
      const onDispatched = vi.fn()
      const raw = makeRaw((m, p, _t, env, _sig, send) => {
        send?.beforeSend?.()
        send?.onDispatched?.()
        const finalParams = send?.prepareRequest
          ? send.prepareRequest({
              params: p,
              envelope: env,
              measure: (cp) => JSON.stringify(cp).length
            }).params
          : p
        return server.dispatch(m, finalParams, env, undefined, send?.idlePassive, () =>
          Promise.resolve()
        )
      })
      const res = await handleDesktopSharedControlRequest(
        raw,
        () => () => {},
        method,
        { id: 'item-1' },
        15_000,
        { orchestrationRequestId: 'orch-1' },
        undefined,
        {
          onDispatched,
          idlePassive: true,
          prepareRequest: ({ params, envelope, measure }) => {
            expect(params).toEqual({ id: 'item-1' })
            expect(measure(params, envelope)).toBeGreaterThan(0)
            return { params, envelope }
          }
        }
      )
      expect(res).toEqual({ id: 'req-1', ok: true, result: large, _meta: META })
      expect(onDispatched).toHaveBeenCalledTimes(1)
      expect(server.maxInFlightParts()).toBeLessThanOrEqual(2)
      const partCalls = server.calls.filter(
        (c) => c.method === staged.RUNTIME_RPC_READ_STAGED_REPLY_METHOD
      )
      expect(partCalls.length).toBeGreaterThanOrEqual(5)
      expect(server.calls[0]?.envelope).toEqual({
        orchestrationRequestId: 'orch-1'
      })
      for (const part of partCalls) {
        expect(part.envelope).toBeUndefined()
        expect(part.idlePassive).toBe(true)
      }
      const parsedPart = staged.RuntimeRpcReadStagedReplyParamsSchema.parse(partCalls[0]!.params)
      expect(server.replies.read('desktop-1', parsedPart.replyId, 0)).toBeNull()
      expect(telemetryMocks.recordRemoteOutcome).toHaveBeenCalledWith('bot_item_staged_reply_ok')
    }
  )

  it('stages and reassembles 5 MiB payloads through the dedicated helper used by observe-only calls', async () => {
    const large = makeLargePayload(5 * 1024 * 1024)
    const server = createRealStagingServer(() => large)
    socketMocks.sendOnSocket.mockImplementation((_conn, method, params, _t, env, _v, _s, caps) =>
      server.dispatch(method, params, env, caps)
    )
    const res = await sendDesktopOneShotRequest(CONN, {
      method: 'bots.items.owner.show',
      params: { id: '1' },
      timeoutMs: 15_000
    })
    expect(res).toEqual({ id: 'req-1', ok: true, result: large, _meta: META })
    expect(server.calls[0]?.caps).toContain(staged.RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY)
    expect(server.calls[1]?.caps).not.toContain(staged.RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY)
    expect(telemetryMocks.recordRemoteOutcome).toHaveBeenCalledWith('bot_item_staged_reply_ok')
  })

  it.each(['shared', 'dedicated'])(
    'reads a large session list over %s control up to its cap without recording a bot item',
    async (route) => {
      const list = {
        sessions: [{ sessionId: 's1', title: makeLargePayload(5 * 1024 * 1024).text }]
      }
      const server = createRealStagingServer(() => list)
      const method = 'aiVault.listSessions'
      const params = { unlimited: true }
      const raw = makeRaw((m, p, _t, env) => server.dispatch(m, p, env))
      socketMocks.sendOnSocket.mockImplementation((_conn, m, p, _t, env, _v, _s, caps) =>
        server.dispatch(m, p, env, caps)
      )

      const request = () =>
        route === 'shared'
          ? handleDesktopSharedControlRequest(raw, () => () => {}, method, params, 15_000)
          : sendDesktopOneShotRequest(CONN, { method, params, timeoutMs: 15_000 })

      expect(await request()).toMatchObject({ ok: true, result: list })

      list.sessions[0]!.title = makeLargePayload(7 * 1024 * 1024).text
      server.calls.length = 0
      expect(await request()).toMatchObject({ ok: false, error: { code: 'reply_too_large' } })
      expect(server.calls).toHaveLength(1)
      expect(telemetryMocks.recordRemoteOutcome).not.toHaveBeenCalled()
    }
  )

  it.each(['dedicated', 'one-link'])('counts a %s capacity refusal exactly once', async (route) => {
    const refusal = errorResponse('r', META, 'reply_too_large', 'Too large')
    if (route === 'one-link') {
      const raw = makeRaw(async (method, _p, _t, _e, _s, send) => {
        send?.beforeSend?.()
        if (method === 'status.get') {
          return successResponse('status', META, META)
        }
        expect(method).toBe('rpc.callInParts')
        return refusal
      })
      setRemoteRuntimeOneLink('capacity', CONN, () => ({
        request: (...args) => handleDesktopSharedControlRequest(raw, () => () => {}, ...args),
        subscribe: () => {
          throw new Error('Unexpected subscription')
        },
        socketGeneration: { peek: () => 1 }
      }))
    } else {
      socketMocks.sendOnSocket.mockResolvedValueOnce(refusal)
    }
    try {
      let verifiedRuntime: string | undefined
      const result = await sendDesktopOneShotRequest(
        CONN,
        { method: 'bots.items.owner.list', params: {}, timeoutMs: 15_000 },
        route === 'one-link'
          ? (status) => {
              if (status.ok) {
                verifiedRuntime = status.result.runtimeId
              }
            }
          : undefined
      )
      if (route === 'one-link') {
        expect(verifiedRuntime).toBe('rt-1')
      }
      expect(result).toEqual(refusal)
      expect(telemetryMocks.recordRemoteOutcome.mock.calls).toEqual([
        ['bot_item_staged_reply_capacity']
      ])
    } finally {
      clearRemoteRuntimeOneLink('capacity')
    }
  })

  it.each([
    ['method_not_found', 'Unknown method: rpc.callInParts'],
    ['forbidden', "Method 'rpc.callInParts' is not served by this computer, so it is not relayed"]
  ])('falls back once on explicit wrapper rejection (%s)', async (code, message) => {
    const onDispatched = vi.fn()
    const methods: string[] = []
    const rawOld = makeRaw(async (method, _p, _t, _e, _s, send) => {
      methods.push(method)
      send?.beforeSend?.()
      send?.onDispatched?.()
      if (method === staged.RUNTIME_RPC_CALL_IN_PARTS_METHOD) {
        return {
          id: 'r1',
          ok: false,
          error: { code, message },
          _meta: META
        }
      }
      return { id: 'r2', ok: true, result: { ok: 1 }, _meta: META }
    })
    const res = await handleDesktopSharedControlRequest(
      rawOld,
      () => () => {},
      'bots.items.owner.show',
      { id: '1' },
      15_000,
      undefined,
      undefined,
      { onDispatched }
    )
    expect(res).toEqual({ id: 'r2', ok: true, result: { ok: 1 }, _meta: META })
    expect(methods).toEqual([staged.RUNTIME_RPC_CALL_IN_PARTS_METHOD, 'bots.items.owner.show'])
    expect(onDispatched).toHaveBeenCalledTimes(1)
    expect(telemetryMocks.recordRemoteOutcome).not.toHaveBeenCalled()
  })

  it('remembers a wrapper refusal only until the socket is replaced', async () => {
    const handle = createDesktopSharedControlRequestHandler()
    const methods: string[] = []
    let socket = 1
    const raw = makeRaw(async (method, _p, _t, _e, _s, send) => {
      methods.push(method)
      send?.beforeSend?.()
      return socket === 1 && method === 'rpc.callInParts'
        ? errorResponse('r', META, 'method_not_found', 'Unknown method: rpc.callInParts')
        : successResponse('r', META, {})
    })
    const captureSocket = () => {
      const captured = socket
      return () => {
        if (captured !== socket) {
          throw new Error('socket changed')
        }
      }
    }
    const show = () => handle(raw, captureSocket, 'bots.items.owner.show', {}, 15_000)
    await show()
    await show()
    socket = 2
    await show()
    await show()
    expect(methods).toEqual([
      'rpc.callInParts',
      'bots.items.owner.show',
      'bots.items.owner.show',
      'rpc.callInParts',
      'rpc.callInParts'
    ])
  })

  it('never retries an inner denial or size refusal', async () => {
    for (const [code, message, expectedOutcome] of [
      ['forbidden', 'Permission denied for bots.items.owner.show via rpc.callInParts', null],
      [staged.RUNTIME_RPC_REPLY_TOO_LARGE_CODE, 'Too large', 'bot_item_staged_reply_capacity']
    ] as const) {
      telemetryMocks.recordRemoteOutcome.mockClear()
      const seen: string[] = []
      const rawErr = makeRaw(async (m) => {
        seen.push(m)
        return { id: 'r1', ok: false, error: { code, message }, _meta: META }
      })
      const out = await handleDesktopSharedControlRequest(
        rawErr,
        () => () => {},
        'bots.items.owner.show',
        {},
        15_000
      )
      expect(out).toMatchObject({ ok: false, error: { code } })
      expect(seen).toEqual([staged.RUNTIME_RPC_CALL_IN_PARTS_METHOD])
      if (expectedOutcome) {
        expect(telemetryMocks.recordRemoteOutcome).toHaveBeenCalledWith(expectedOutcome)
      } else {
        expect(telemetryMocks.recordRemoteOutcome).not.toHaveBeenCalled()
      }
    }
  })

  it('handles abort, expired handle, socket generation replacement, malformed reply, and timeout distinctly', async () => {
    const large = makeLargePayload(5 * 1024 * 1024)

    // 1. Abort between parts
    const ac = new AbortController()
    const s1 = createRealStagingServer(() => large)
    let partIdx = 0
    const rawAbort = makeRaw((m, p, _t, env, sig, send) => {
      send?.beforeSend?.()
      if (m === staged.RUNTIME_RPC_READ_STAGED_REPLY_METHOD && ++partIdx === 2) {
        ac.abort()
      }
      return s1.dispatch(m, p, env, undefined, undefined, () => {
        sig?.throwIfAborted()
      })
    })
    await expect(
      handleDesktopSharedControlRequest(
        rawAbort,
        () => () => {},
        'bots.items.owner.show',
        {},
        15_000,
        undefined,
        ac.signal
      )
    ).rejects.toThrow()
    expect(telemetryMocks.recordRemoteOutcome).toHaveBeenCalledWith('bot_item_staged_reply_aborted')

    // 2. Expired handle
    telemetryMocks.recordRemoteOutcome.mockClear()
    const s2 = createRealStagingServer(() => large)
    const rawExpired = makeRaw((m, p, _t, env, _sig, send) => {
      send?.beforeSend?.()
      if (m === staged.RUNTIME_RPC_READ_STAGED_REPLY_METHOD) {
        return Promise.resolve({
          id: 'p',
          ok: false,
          error: { code: 'not_found', message: 'gone' },
          _meta: META
        })
      }
      return s2.dispatch(m, p, env)
    })
    const expRes = await handleDesktopSharedControlRequest(
      rawExpired,
      () => () => {},
      'bots.items.owner.show',
      {},
      15_000
    )
    expect(expRes).toMatchObject({ ok: false, error: { code: 'staged_reply_expired' } })
    expect(telemetryMocks.recordRemoteOutcome).toHaveBeenCalledWith('bot_item_staged_reply_expired')

    // 3. Socket generation replacement blocks part send
    telemetryMocks.recordRemoteOutcome.mockClear()
    let gen = 1
    const s3 = createRealStagingServer(() => large)
    const rawGen = makeRaw((m, p, _t, env, _sig, send) => {
      send?.beforeSend?.()
      if (m === staged.RUNTIME_RPC_CALL_IN_PARTS_METHOD) {
        const out = s3.dispatch(m, p, env)
        gen = 2
        return out
      }
      return s3.dispatch(m, p, env)
    })
    await expect(
      handleDesktopSharedControlRequest(
        rawGen,
        () => {
          const captured = gen
          return () => {
            if (gen !== captured) {
              throw new RemoteRuntimeClientError('remote_runtime_unavailable', 'socket changed')
            }
          }
        },
        'bots.items.owner.show',
        {},
        15_000
      )
    ).rejects.toMatchObject({ code: 'remote_runtime_unavailable' })
    expect(
      s3.calls.filter((c) => c.method === staged.RUNTIME_RPC_READ_STAGED_REPLY_METHOD)
    ).toHaveLength(0)
    expect(telemetryMocks.recordRemoteOutcome).toHaveBeenCalledWith(
      'bot_item_staged_reply_disconnected'
    )

    // 4. Malformed reply
    telemetryMocks.recordRemoteOutcome.mockClear()
    const rawBad = makeRaw(async (m) =>
      m === staged.RUNTIME_RPC_CALL_IN_PARTS_METHOD
        ? {
            id: 'r1',
            ok: false,
            error: {
              code: staged.RUNTIME_RPC_REPLY_IN_PARTS_CODE,
              message: '',
              data: { replyId: 'x', length: 5 }
            },
            _meta: META
          }
        : { id: 'p', ok: true, result: { text: '{bad!' }, _meta: META }
    )
    await expect(
      handleDesktopSharedControlRequest(rawBad, () => () => {}, 'bots.items.owner.show', {}, 15_000)
    ).rejects.toMatchObject({ code: 'invalid_runtime_response' })
    expect(telemetryMocks.recordRemoteOutcome).toHaveBeenCalledWith(
      'bot_item_staged_reply_malformed'
    )

    // 5. Budget timeout across parts (sibling non-item call on same connection stays unaffected)
    telemetryMocks.recordRemoteOutcome.mockClear()
    const s5 = createRealStagingServer((m) => (m === 'status.get' ? { ready: true } : large))
    const rawTimeout = makeRaw((m, p, _t, env) => s5.dispatch(m, p, env))
    await expect(
      handleDesktopSharedControlRequest(rawTimeout, () => () => {}, 'bots.items.owner.show', {}, 0)
    ).rejects.toMatchObject({ code: 'runtime_timeout' })
    expect(telemetryMocks.recordRemoteOutcome).toHaveBeenCalledWith('bot_item_staged_reply_timeout')
    const sibling = await handleDesktopSharedControlRequest(
      rawTimeout,
      () => () => {},
      'status.get',
      undefined,
      15_000
    )
    expect(sibling.ok).toBe(true)
  })

  it('validates staged reply telemetry keys on remote_outcomes_daily and keeps them main-only', () => {
    const daily = remoteOutcomesEventSchemas.remote_outcomes_daily.safeParse({
      usage_day: '2026-12-26',
      bot_item_staged_reply_ok: 2,
      bot_item_staged_reply_expired: 1,
      bot_item_staged_reply_malformed: 1,
      bot_item_staged_reply_timeout: 1,
      bot_item_staged_reply_disconnected: 1,
      bot_item_staged_reply_aborted: 1,
      bot_item_staged_reply_capacity: 1
    })
    expect(daily.success).toBe(true)
    expect(
      remoteOutcomesEventSchemas.remote_outcome_observed.safeParse({
        key: 'bot_item_staged_reply_ok'
      }).success
    ).toBe(false)
  })
})
