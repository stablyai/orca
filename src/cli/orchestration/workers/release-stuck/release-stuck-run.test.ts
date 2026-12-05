import { describe, expect, it } from 'vitest'
import { RuntimeClientError, RuntimeRpcFailureError } from '../../../runtime/connection/types'
import {
  runReleaseStuck,
  type ReleaseStuckClient,
  type ReleaseStuckDeps
} from './release-stuck-handler'
import type { SignalSource } from './release-stuck-interrupt'

type Row = {
  dispatchId: string
  workerState: string
  terminalState: string
  host: { kind: string; id: string | null } | null
  liveness: string
  server?: unknown
}

function stuckRow(dispatchId: string, overrides: Partial<Row> = {}): Row {
  return {
    dispatchId,
    workerState: 'succeeded',
    terminalState: 'release_unknown',
    host: { kind: 'local', id: 'local' },
    liveness: 'unverifiable',
    ...overrides
  }
}

function rpcFailure(code: string): RuntimeRpcFailureError {
  return new RuntimeRpcFailureError({
    id: 'r',
    ok: false,
    error: { code, message: `${code} failure` },
    _meta: { runtimeId: 'rt' }
  })
}

type Handlers = {
  list?: (params: Record<string, unknown>, call: number) => unknown
  show?: (dispatchId: string) => unknown
  release?: (dispatchId: string, requestId: string | undefined) => unknown
}

/** A scripted runtime: rows page 100 at a time; show and release answer per handler. */
function scriptedClient(
  rows: Row[],
  handlers: Handlers = {},
  route: { isRemote: boolean; environmentSelector: string | null } = {
    isRemote: false,
    environmentSelector: null
  }
) {
  const calls: { method: string; params: Record<string, unknown>; requestId?: string }[] = []
  let inFlightReleases = 0
  let maxInFlightReleases = 0
  let listCalls = 0
  const defaultList = (params: Record<string, unknown>) => {
    const offset = Number(params.cursor ?? 0)
    const filtered = params.terminalState
      ? rows.filter((r) => r.terminalState === params.terminalState)
      : rows
    const page = filtered.slice(offset, offset + 100)
    return {
      workers: page.map((r) => ({
        dispatchId: r.dispatchId,
        workerState: r.workerState,
        terminalState: r.terminalState,
        ...(r.server ? { server: r.server } : {}),
        projection: { host: r.host, liveness: { verdict: r.liveness } }
      })),
      counts: {},
      page: {
        hasMore: offset + 100 < filtered.length,
        nextCursor: offset + 100 < filtered.length ? String(offset + 100) : null,
        total: filtered.length
      }
    }
  }
  const defaultShow = (dispatchId: string) => {
    const r = rows.find((candidate) => candidate.dispatchId === dispatchId)!
    return {
      worker: { state: r.workerState },
      projection: { host: r.host, liveness: { verdict: r.liveness } },
      terminalResource: { releaseState: 'unknown', ownerDispatchId: dispatchId },
      observation: { status: 'missing' }
    }
  }
  const client: ReleaseStuckClient = {
    isRemote: route.isRemote,
    environmentSelector: route.environmentSelector,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scripted runtime answers each method with the shape the command reads.
    call: (async (
      method: string,
      params: Record<string, unknown>,
      options?: { orchestrationRequestId?: string }
    ) => {
      calls.push({ method, params, requestId: options?.orchestrationRequestId })
      const wrap = (result: unknown) => ({ id: 'x', ok: true, result, _meta: { runtimeId: 'rt' } })
      if (method === 'orchestration.workerList') {
        listCalls += 1
        return wrap(await (handlers.list ?? defaultList)(params, listCalls))
      }
      if (method === 'orchestration.workerShow') {
        return wrap(await (handlers.show ?? defaultShow)(String(params.dispatch)))
      }
      inFlightReleases += 1
      maxInFlightReleases = Math.max(maxInFlightReleases, inFlightReleases)
      try {
        const answer = handlers.release
          ? await handlers.release(String(params.dispatch), options?.orchestrationRequestId)
          : { state: 'released', processAction: 'none' }
        return wrap(answer)
      } finally {
        inFlightReleases -= 1
      }
    }) as ReleaseStuckClient['call']
  }
  return { client, calls, maxInFlight: () => maxInFlightReleases }
}

function signalSource() {
  const listeners = new Set<() => void>()
  const source: SignalSource = { on: (l) => listeners.add(l), off: (l) => listeners.delete(l) }
  return { source, press: () => [...listeners].forEach((l) => l()), count: () => listeners.size }
}

type ParsedReport = {
  ok: boolean
  // oxlint-disable-next-line typescript/no-explicit-any -- SAFETY: assertions below read the JSON report's nested fields directly.
  result: Record<string, any>
  error?: { code: string }
}

async function run(
  client: ReleaseStuckClient,
  flags: Record<string, string | boolean>,
  options: { signals?: SignalSource; json?: boolean; onClientBuilt?: () => void } = {}
) {
  const stdout: string[] = []
  const stderr: string[] = []
  const exits: number[] = []
  let exitCode: number | undefined
  let requests = 0
  let cleaned = false
  const deps: ReleaseStuckDeps = {
    signals: options.signals ?? signalSource().source,
    // A fixed clock: no row ever reads as slow, so only explicit stops end a run.
    now: () => 0,
    newRequestId: () => `req_${++requests}`,
    stdout: async (text) => {
      stdout.push(text)
    },
    stderr: (text) => stderr.push(text),
    stderrIsTTY: false,
    closeEnvironmentStore: async () => {
      cleaned = true
    },
    exit: (code) => exits.push(code),
    setExitCode: (code) => {
      exitCode = code
    }
  }
  const json = options.json ?? true
  await runReleaseStuck(
    {
      flags: new Map(Object.entries({ ...(json ? { json: true } : {}), ...flags })),
      getClient: () => {
        options.onClientBuilt?.()
        return client
      },
      json
    },
    deps
  )
  const parsed: ParsedReport | null = json ? JSON.parse(stdout.join('')) : null
  return { stdout: stdout.join(''), stderr: stderr.join(''), exits, exitCode, cleaned, parsed }
}

describe('worker-release-stuck listing', () => {
  it('reads every page, fails closed on persistent expiry, and filters fallback rows before classifying', async () => {
    const rows = Array.from({ length: 250 }, (_, i) => stuckRow(`ctx_${i}`))
    const paged = scriptedClient(rows)
    const preview = await run(paged.client, {})
    expect(preview.parsed!.result.plan.candidates).toBe(250)
    expect(paged.calls.filter((c) => c.method === 'orchestration.workerList')).toHaveLength(3)
    expect(paged.calls.some((c) => c.method !== 'orchestration.workerList')).toBe(false)

    const expiring = scriptedClient(rows, {
      list: () => Promise.reject(rpcFailure('worker_list_cursor_expired'))
    })
    const closed = await run(expiring.client, { yes: true })
    expect(closed.parsed!.result.stoppedBy).toBe('listing_incomplete')
    expect(expiring.calls.filter((c) => c.method === 'orchestration.workerList')).toHaveLength(3)
    expect(expiring.calls.some((c) => c.method === 'orchestration.workerRelease')).toBe(false)
    expect(closed.exitCode).toBe(1)

    const mixed = [
      stuckRow('ctx_stuck'),
      stuckRow('ctx_peer', { server: { name: 'peer' } }),
      stuckRow('ctx_peer_live', { server: { name: 'peer' }, terminalState: 'active' }),
      stuckRow('ctx_done', { terminalState: 'released' })
    ]
    const fallback = scriptedClient(mixed, {
      list: (params) => {
        if (params.terminalState) {
          throw rpcFailure('worker_list_snapshot_too_large')
        }
        return {
          workers: mixed.map((r) => ({
            dispatchId: r.dispatchId,
            workerState: r.workerState,
            terminalState: r.terminalState,
            ...(r.server ? { server: r.server } : {}),
            projection: { host: r.host, liveness: { verdict: r.liveness } }
          })),
          page: { hasMore: false, nextCursor: null, total: mixed.length }
        }
      }
    })
    const counted = (await run(fallback.client, {})).parsed!.result.plan
    expect(counted).toMatchObject({ total: 2, candidates: 1, fallback: true })
    expect(counted.excluded.paired_server).toEqual({ count: 1, dispatchIds: ['ctx_peer'] })
  })

  it('classifies from the projected host and keeps every excluded id in JSON', async () => {
    const remote = Array.from({ length: 11 }, (_, i) =>
      stuckRow(`ctx_remote_${i}`, { host: { kind: 'remote', id: 'build-box' } })
    )
    const rows = [
      ...remote,
      stuckRow('ctx_unknown_host', { host: { kind: 'remote', id: 'unknown' } }),
      stuckRow('ctx_no_host', { host: null }),
      stuckRow('ctx_live', { liveness: 'live' }),
      stuckRow('ctx_working', { workerState: 'running' }),
      stuckRow('ctx_wsl', { host: { kind: 'local', id: 'local' } })
    ]
    const result = await run(scriptedClient(rows).client, {})
    const plan = result.parsed!.result.plan
    expect(plan.candidates).toBe(1)
    expect(plan.excluded.remote_unsupported['build-box'].dispatchIds).toHaveLength(11)
    expect(plan.excluded.remote_unsupported['build-box'].dispatchIds).toContain('ctx_remote_10')
    expect(plan.excluded.host_unreadable.dispatchIds).toEqual(['ctx_unknown_host', 'ctx_no_host'])
    expect(plan.excluded.running_now.dispatchIds).toEqual(['ctx_live'])
    expect(plan.excluded.still_working.dispatchIds).toEqual(['ctx_working'])

    const human = await run(scriptedClient(rows).client, {}, { json: false })
    expect(human.stdout).toContain('11 on remote host build-box: not supported yet')
    expect(human.stdout).toContain('and 1 more; use --json')
    expect(human.stdout).not.toContain('ctx_remote_10')
  })
})

describe('worker-release-stuck release loop', () => {
  it('skips on an exact live observation even when the projection is stale', async () => {
    const harness = scriptedClient([stuckRow('ctx_a'), stuckRow('ctx_b')], {
      show: (id) => ({
        worker: { state: 'succeeded' },
        projection: { host: { kind: 'local', id: 'local' }, liveness: { verdict: 'unverifiable' } },
        terminalResource: { releaseState: 'unknown', ownerDispatchId: id },
        observation: { status: id === 'ctx_a' ? 'live' : 'missing' }
      })
    })
    const result = await run(harness.client, { yes: true })
    expect(
      result.parsed!.result.results.map((r: { outcome: string; reason: string }) => [
        r.outcome,
        r.reason
      ])
    ).toEqual([
      ['skipped', 'running_now'],
      ['released', null]
    ])
    expect(
      harness.calls
        .filter((c) => c.method === 'orchestration.workerRelease')
        .map((c) => c.params.dispatch)
    ).toEqual(['ctx_b'])
  })

  it('stops at the first ambiguous release and never starts another', async () => {
    const harness = scriptedClient([stuckRow('ctx_a'), stuckRow('ctx_b'), stuckRow('ctx_c')], {
      release: (id) => {
        if (id === 'ctx_b') {
          throw new RuntimeClientError(
            'runtime_timeout',
            'Timed out. Orchestration mutation request ID: req_2.',
            {
              orchestrationRequestId: 'req_2',
              originalCommand: [
                'orca',
                'orchestration',
                'worker-release-stuck',
                '--yes',
                '--retry-request',
                'req_2'
              ]
            }
          )
        }
        return { state: 'released', processAction: 'closed_agent_terminal' }
      }
    })
    const result = await run(harness.client, { yes: true })
    const releases = harness.calls.filter((c) => c.method === 'orchestration.workerRelease')
    expect(releases.map((c) => c.params.dispatch)).toEqual(['ctx_a', 'ctx_b'])
    expect(new Set(releases.map((c) => c.requestId)).size).toBe(2)
    expect(harness.maxInFlight()).toBe(1)
    expect(result.parsed!.result).toMatchObject({
      stoppedBy: 'release_unresolved',
      unresolved: [{ dispatchId: 'ctx_b', requestId: 'req_2' }],
      summary: { released: 1, unresolved: 1, notAttempted: 1 }
    })
    expect(result.stdout).not.toContain('retry-request')
    expect(result.stdout).not.toContain('Timed out')
    expect(result.exitCode).toBe(1)
  })

  it('classifies runtime answers, unsent requests and refusals per the stop rules', async () => {
    const answers: Record<string, () => unknown> = {
      ctx_a: () => {
        throw rpcFailure('dispatch_inactive')
      },
      ctx_b: () => ({ state: 'retained', reason: 'identity_unproven', processAction: 'none' }),
      ctx_c: () => ({ state: 'release_pending', processAction: 'none' }),
      ctx_d: () => {
        throw rpcFailure('forbidden')
      }
    }
    const refused = scriptedClient(
      ['ctx_a', 'ctx_b', 'ctx_c', 'ctx_d', 'ctx_e'].map((id) => stuckRow(id)),
      {
        release: (id) => answers[id]()
      }
    )
    const result = (await run(refused.client, { yes: true })).parsed!.result
    expect(result.results.map((r: { outcome: string }) => r.outcome)).toEqual([
      'failed',
      'still_stuck',
      'pending',
      'failed'
    ])
    expect(result.stoppedBy).toBe('forbidden')

    const unsent = new RuntimeClientError('runtime_unavailable', 'down', { requestSent: false })
    const down = scriptedClient(
      ['ctx_a', 'ctx_b', 'ctx_c', 'ctx_d'].map((id) => stuckRow(id)),
      {
        release: () => {
          throw unsent
        }
      }
    )
    const stopped = (await run(down.client, { yes: true })).parsed!.result
    expect(stopped.stoppedBy).toBe('runtime_unavailable')
    expect(stopped.results).toHaveLength(3)

    const old = scriptedClient([stuckRow('ctx_a'), stuckRow('ctx_b')], {
      release: () => {
        throw new RuntimeClientError('orchestration_migration_required', 'No effects were applied.')
      }
    })
    const incompatible = await run(old.client, { yes: true })
    expect(incompatible.parsed!.result.stoppedBy).toBe('runtime_incompatible')
    expect(old.calls.filter((c) => c.method === 'orchestration.workerRelease')).toHaveLength(1)
    expect(incompatible.exitCode).toBe(1)
  })
})

describe('worker-release-stuck failures that never reached a runtime', () => {
  it('fails a run whose only release never left, and keeps show and release failures apart', async () => {
    const unsent = new RuntimeClientError('runtime_unavailable', 'down', { requestSent: false })
    const one = scriptedClient([stuckRow('ctx_a')], {
      release: () => {
        throw unsent
      }
    })
    const single = await run(one.client, { yes: true })
    expect(single.parsed!.result.stoppedBy).toBeNull()
    expect(single.parsed!.ok).toBe(false)
    expect(single.exitCode).toBe(1)

    let shows = 0
    const mixed = scriptedClient(
      ['ctx_a', 'ctx_b', 'ctx_c', 'ctx_d'].map((id) => stuckRow(id)),
      {
        show: (id) => {
          shows += 1
          if (shows > 1 && shows < 4) {
            throw new RuntimeClientError('runtime_unavailable', 'down', { requestSent: false })
          }
          return {
            worker: { state: 'succeeded' },
            projection: { host: { kind: 'local', id: 'local' }, liveness: { verdict: 'missing' } },
            terminalResource: { releaseState: 'unknown', ownerDispatchId: id },
            observation: { status: 'missing' }
          }
        },
        release: () => {
          throw unsent
        }
      }
    )
    const apart = (await run(mixed.client, { yes: true })).parsed!.result
    expect(apart.results).toHaveLength(4)
    expect(apart.stoppedBy).toBeNull()
  })

  it('rejects an empty --run instead of widening to every Run', async () => {
    const harness = scriptedClient([stuckRow('ctx_a')])
    const result = await run(harness.client, { run: '', yes: true })
    expect(result.parsed!.result.stoppedBy).toBe('invalid_argument')
    expect(harness.calls).toHaveLength(0)
  })
})

describe('worker-release-stuck interrupt', () => {
  it('abandons a listing or show at once and cleans up before exiting 130', async () => {
    for (const phase of ['list', 'show'] as const) {
      const signals = signalSource()
      const never = () => {
        setTimeout(signals.press, 0)
        return new Promise(() => {})
      }
      const harness = scriptedClient(
        [stuckRow('ctx_a')],
        phase === 'list' ? { list: never } : { show: never }
      )
      const result = await run(harness.client, { yes: true }, { signals: signals.source })
      expect(result.exits).toEqual([130])
      expect(result.cleaned).toBe(true)
      expect(result.parsed!.result.stoppedBy).toBe('interrupted')
      expect(harness.calls.some((c) => c.method === 'orchestration.workerRelease')).toBe(false)
      expect(signals.count()).toBe(0)
    }
  })

  it('gives an in-flight release a short grace, records it unresolved, and starts nothing after its late reply', async () => {
    const signals = signalSource()
    let lateReply: ((value: unknown) => void) | undefined
    const harness = scriptedClient([stuckRow('ctx_a'), stuckRow('ctx_b')], {
      release: () => {
        setTimeout(signals.press, 0)
        // The runtime keeps working after the command gave up waiting for it.
        return new Promise((resolve) => {
          lateReply = resolve
        })
      }
    })
    const result = await run(harness.client, { yes: true }, { signals: signals.source })
    lateReply?.({ state: 'released', processAction: 'none' })
    await Promise.resolve()
    expect(harness.calls.filter((c) => c.method === 'orchestration.workerRelease')).toHaveLength(1)
    expect(result.exits).toEqual([130])
    expect(result.parsed!.result).toMatchObject({
      stoppedBy: 'interrupted',
      inFlightDispatchId: 'ctx_a',
      unresolved: [{ dispatchId: 'ctx_a', requestId: 'req_1' }]
    })
    const human = await run(
      scriptedClient([stuckRow('ctx_a')], {
        release: () => {
          setTimeout(signals.press, 0)
          return new Promise(() => {})
        }
      }).client,
      { yes: true },
      { signals: signals.source, json: false }
    )
    expect(human.stdout).toContain('Check the unresolved release above before running')
    expect(human.stdout).not.toContain('Run the same command again to continue.')
  })

  it('exits 130 when the interrupted release is refused within the grace, and 1 without Ctrl-C', async () => {
    const signals = signalSource()
    const refusing = (press: boolean) =>
      scriptedClient([stuckRow('ctx_a'), stuckRow('ctx_b')], {
        release: () =>
          new Promise((_resolve, reject) =>
            setTimeout(() => {
              if (press) {
                signals.press()
              }
              reject(rpcFailure('forbidden'))
            }, 0)
          )
      }).client
    const interrupted = await run(refusing(true), { yes: true }, { signals: signals.source })
    expect(interrupted.exits).toEqual([130])
    expect(interrupted.parsed!.result.results).toMatchObject([
      { dispatchId: 'ctx_a', outcome: 'failed', errorCode: 'forbidden', requestId: 'req_1' }
    ])
    const plain = await run(refusing(false), { yes: true })
    expect(plain.exits).toEqual([])
    expect(plain.exitCode).toBe(1)
    expect(plain.parsed!.result.stoppedBy).toBe('forbidden')
  })

  it('still exits 130 when the last release answers within the grace', async () => {
    const signals = signalSource()
    const harness = scriptedClient([stuckRow('ctx_a'), stuckRow('ctx_b')], {
      release: (id) => {
        if (id === 'ctx_b') {
          // Ctrl-C lands first; the release answers right after, inside the grace.
          return new Promise((resolve) =>
            setTimeout(() => {
              signals.press()
              resolve({ state: 'released', processAction: 'none' })
            }, 0)
          )
        }
        return { state: 'released', processAction: 'none' }
      }
    })
    const runs: Record<string, string | boolean>[] = [{ yes: true }, { yes: true, limit: '2' }]
    for (const flags of runs) {
      const result = await run(harness.client, flags, { signals: signals.source })
      expect(result.exits).toEqual([130])
      expect(result.parsed!.result.stoppedBy).toBe('interrupted')
      expect(result.parsed!.result.summary.released).toBe(2)
    }
  })
})

describe('worker-release-stuck target', () => {
  it('refuses a left-in pairing placeholder before building a client', async () => {
    let built = false
    const result = await run(
      scriptedClient([]).client,
      { 'pairing-code': '<paste code>', 'expect-paired': true, yes: true },
      {
        onClientBuilt: () => {
          built = true
        }
      }
    )
    expect(built).toBe(false)
    expect(result.parsed!.result.stoppedBy).toBe('target_placeholder')
    expect(result.exitCode).toBe(1)
  })

  it('refuses a paired line whose code was deleted, even with an ambient pairing code', async () => {
    const ambient = scriptedClient(
      [stuckRow('ctx_a')],
      {},
      { isRemote: true, environmentSelector: null }
    )
    const result = await run(ambient.client, { 'expect-paired': true, yes: true })
    expect(result.parsed!.result.stoppedBy).toBe('target_mismatch')
    expect(ambient.calls).toHaveLength(0)
  })

  it('requires --run on another Orca and pins printed commands to the target', async () => {
    const remote = scriptedClient(
      [stuckRow('ctx_a')],
      {},
      { isRemote: true, environmentSelector: 'env_1' }
    )
    const refused = await run(remote.client, { environment: 'build-env' })
    expect(refused.parsed!.result.stoppedBy).toBe('remote_requires_run')
    expect(remote.calls).toHaveLength(0)

    const scoped = await run(
      remote.client,
      { environment: 'build-env', run: 'run_x' },
      { json: false }
    )
    expect(scoped.stdout).toContain('--run run_x --environment build-env --yes')
    expect(scoped.stdout).toContain('may refuse changes outside the Run')

    const local = await run(scriptedClient([stuckRow('ctx_a')]).client, {}, { json: false })
    expect(local.stdout).toContain('worker-release-stuck --environment local --yes')
  })

  it('never echoes a real pairing code in text or JSON', async () => {
    const code = 'orca://pair?code=SECRET-7f3a'
    const rows = [stuckRow('ctx_a'), stuckRow('ctx_live', { liveness: 'live' })]
    for (const json of [true, false]) {
      for (const yes of [false, true]) {
        const paired = scriptedClient(rows, {}, { isRemote: true, environmentSelector: null })
        const result = await run(
          paired.client,
          { 'pairing-code': code, run: 'run_x', ...(yes ? { yes: true } : {}) },
          { json }
        )
        expect(result.stdout + result.stderr).not.toContain('SECRET-7f3a')
      }
    }
  })

  it('refuses a bare --expect-runtime before any request', async () => {
    const paired = scriptedClient(
      [stuckRow('ctx_a')],
      {},
      { isRemote: true, environmentSelector: null }
    )
    const result = await run(paired.client, {
      'pairing-code': 'orca://pair?code=X1',
      'expect-paired': true,
      'expect-runtime': true,
      run: 'run_x',
      yes: true
    })
    expect(result.parsed!.result.stoppedBy).toBe('invalid_argument')
    expect(paired.calls).toHaveLength(0)
  })

  it('pins a paired confirm line to the previewed Orca start and refuses any other before releasing', async () => {
    const paired = () =>
      scriptedClient([stuckRow('ctx_a')], {}, { isRemote: true, environmentSelector: null })
    const preview = await run(
      paired().client,
      { 'pairing-code': 'orca://pair?code=X1', run: 'run_x' },
      { json: false }
    )
    expect(preview.stdout).toMatch(/--expect-paired --expect-runtime rt --yes/)

    const other = paired()
    const refused = await run(other.client, {
      'pairing-code': 'orca://pair?code=X2',
      'expect-paired': true,
      'expect-runtime': 'rt-previewed',
      run: 'run_x',
      yes: true
    })
    expect(refused.parsed!.result.stoppedBy).toBe('target_mismatch')
    expect(other.calls.some((c) => c.method !== 'orchestration.workerList')).toBe(false)
    expect(refused.exitCode).toBe(1)
  })
})
