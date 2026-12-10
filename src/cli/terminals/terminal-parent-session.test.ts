import { afterEach, describe, expect, it } from 'vitest'
import {
  assertParentSessionCapability,
  resolveParentSessionFlag
} from './terminal-parent-session-flag'
import { RuntimeClientError } from '../runtime/connection/types'
import { TERMINAL_CREATE_PARENT_SESSION_RUNTIME_CAPABILITY } from '../../shared/terminal/runtime-policy/terminal-runtime-capabilities'
import { RemoteRuntimeCompatGate } from '../runtime/connection/remote-runtime-compat-gate'
import {
  MIN_COMPATIBLE_RUNTIME_SERVER_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../shared/remote-runtime/protocol/protocol-version'
import type {
  CliStatusResult,
  RuntimeStatus
} from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  sendWebSocketRequest,
  sendWebSocketRequestWithStatusPreflight
} from '../runtime/connection/websocket-transport'

const SESSION_ID = '11111111-1111-4111-8111-111111111111'

function makeCliStatus(opts: {
  state: CliStatusResult['runtime']['state']
  reachable: boolean
  runtimeId: string | null
  capabilities: string[]
}): CliStatusResult {
  return {
    app: { running: opts.reachable, pid: opts.reachable ? 100 : null },
    runtime: opts,
    graph: { state: opts.reachable ? 'ready' : 'not_running' }
  }
}

function makeRuntimeStatus(runtimeId: string, capabilities: string[]): RuntimeStatus {
  return {
    runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
    protocolVersion: RUNTIME_PROTOCOL_VERSION,
    minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_SERVER_VERSION,
    minCompatibleMobileVersion: MIN_COMPATIBLE_RUNTIME_SERVER_VERSION,
    capabilities,
    runtimeId,
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: 1,
    liveTabCount: 0,
    liveLeafCount: 0
  }
}

describe('CLI --parent-session flag parsing and capability fencing', () => {
  const originalSessionId = process.env.ORCA_AGENT_SESSION_ID

  afterEach(() => {
    if (originalSessionId === undefined) {
      delete process.env.ORCA_AGENT_SESSION_ID
    } else {
      process.env.ORCA_AGENT_SESSION_ID = originalSessionId
    }
  })

  it('normalizes bare IDs, orca_session_id addresses, and auto from ORCA_AGENT_SESSION_ID', () => {
    expect(resolveParentSessionFlag(new Map([['parent-session', SESSION_ID]]))).toBe(SESSION_ID)
    expect(
      resolveParentSessionFlag(new Map([['parent-session', `orca_session_id:${SESSION_ID}`]]))
    ).toBe(SESSION_ID)

    process.env.ORCA_AGENT_SESSION_ID = `orca_session_id:${SESSION_ID}`
    expect(resolveParentSessionFlag(new Map([['parent-session', 'auto']]))).toBe(SESSION_ID)

    delete process.env.ORCA_AGENT_SESSION_ID
    expect(() => resolveParentSessionFlag(new Map([['parent-session', 'auto']]))).toThrowError(
      RuntimeClientError
    )
    expect(() =>
      resolveParentSessionFlag(new Map([['parent-session', 'term_not_a_session']]))
    ).toThrowError(RuntimeClientError)
  })

  it('refuses hosts that are unreachable or omit terminal.create-parent-session.v1', () => {
    expect(() =>
      assertParentSessionCapability(
        {
          ok: true,
          id: 'status',
          _meta: { runtimeId: 'rt-1' },
          result: makeCliStatus({
            state: 'not_running',
            reachable: false,
            runtimeId: null,
            capabilities: []
          })
        },
        'create'
      )
    ).toThrowError(RuntimeClientError)

    expect(() =>
      assertParentSessionCapability(
        {
          ok: true,
          id: 'status',
          _meta: { runtimeId: 'rt-1' },
          result: makeCliStatus({
            state: 'ready',
            reachable: true,
            runtimeId: 'rt-1',
            capabilities: []
          })
        },
        'list'
      )
    ).toThrowError(RuntimeClientError)

    expect(() =>
      assertParentSessionCapability(
        {
          ok: true,
          id: 'status',
          _meta: { runtimeId: 'rt-1' },
          result: makeCliStatus({
            state: 'ready',
            reachable: true,
            runtimeId: 'rt-1',
            capabilities: [TERMINAL_CREATE_PARENT_SESSION_RUNTIME_CAPABILITY]
          })
        },
        'create'
      )
    ).not.toThrow()
  })

  it('fences remote WebSocket dispatch when preflightRuntimeId no longer matches the paired host', async () => {
    const gate = new RemoteRuntimeCompatGate('/tmp/orca-test', null)
    gate.noteVerifiedStatus(
      makeRuntimeStatus('rt-new', [TERMINAL_CREATE_PARENT_SESSION_RUNTIME_CAPABILITY])
    )

    let directCalls = 0
    let preflightCalls = 0
    const sendDirect: typeof sendWebSocketRequest = async () => {
      directCalls += 1
      throw new Error('direct WebSocket dispatch must not run when preflightRuntimeId is pinned')
    }
    const sendWithPreflight: typeof sendWebSocketRequestWithStatusPreflight = async (
      _conn,
      _method,
      _params,
      _timeout,
      validateStatus
    ) => {
      preflightCalls += 1
      validateStatus({
        ok: true,
        id: 'preflight',
        _meta: { runtimeId: 'rt-older-replaced' },
        result: makeRuntimeStatus('rt-older-replaced', [])
      })
      throw new Error('preflight should have rejected before sending RPC')
    }

    await expect(
      gate.send({
        transport: {
          sendWebSocketRequest: sendDirect,
          sendWebSocketRequestWithStatusPreflight: sendWithPreflight
        },
        connection: {
          endpoint: 'ws://127.0.0.1:1234',
          hostPublicKeyB64: 'pk',
          credential: { kind: 'token', deviceToken: 'tok' }
        },
        method: 'terminal.create',
        params: { parentSessionId: SESSION_ID },
        timeoutMs: 5_000,
        options: { preflightRuntimeId: 'rt-new' }
      })
    ).rejects.toMatchObject({ code: 'runtime_environment_changed' })
    expect(directCalls).toBe(0)
    expect(preflightCalls).toBe(1)
  })
})
