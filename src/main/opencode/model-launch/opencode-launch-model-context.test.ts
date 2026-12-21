import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderChild } from '../../provider-process/provider-child'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import type {
  ProviderSpawnSpec,
  ProviderSupervisorOptions
} from '../../provider-process/provider-process-supervisor'

const {
  createProviderSpawnSpec,
  spawnProviderProcess,
  stopSupervisedChildProcess,
  timerDelayMock
} = vi.hoisted(() => ({
  createProviderSpawnSpec:
    vi.fn<
      (
        launch: ProviderProcessLaunch,
        baseEnv: NodeJS.ProcessEnv,
        platform: NodeJS.Platform,
        options?: ProviderSupervisorOptions
      ) => ProviderSpawnSpec
    >(),
  spawnProviderProcess: vi.fn<(spec: ProviderSpawnSpec) => ProviderChild>(),
  stopSupervisedChildProcess:
    vi.fn<(child: ProviderChild) => Promise<{ root: 'exited'; tree: null }>>(),
  timerDelayMock:
    vi.fn<(ms?: number, value?: unknown, options?: { signal?: AbortSignal }) => Promise<unknown>>()
}))

vi.mock('node:timers/promises', () => ({
  setTimeout: (
    ms?: number,
    value?: unknown,
    options?: { signal?: AbortSignal }
  ): Promise<unknown> => timerDelayMock(ms, value, options)
}))

vi.mock('../../provider-process/provider-process-supervisor', () => ({
  createProviderSpawnSpec
}))

vi.mock('../../provider-process/provider-process-spawn', () => ({
  spawnProviderProcess
}))

vi.mock('../../provider-process/supervised-child-process-stop', () => ({
  stopSupervisedChildProcess
}))

import { probeOpenCodeLaunchModelContext } from './opencode-launch-model-context'

class FakeProviderChild extends EventEmitter implements ProviderChild {
  readonly pid = 4242
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly connected = false
  killed = false
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  readonly ownerScopeReady = Promise.resolve()
  ready = Promise.resolve()
  readonly groupVerdict: ProviderChild['groupVerdict'] = 'exited'
  kill = (): boolean => {
    this.killed = true
    return true
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function requestUrl(input: string | URL | Request): URL {
  if (input instanceof URL) {
    return input
  }
  return new URL(typeof input === 'string' ? input : input.url)
}

function authorizationHeader(init?: RequestInit): string | null {
  return new Headers(init?.headers).get('Authorization')
}

describe('probeOpenCodeLaunchModelContext', () => {
  let activeChild: FakeProviderChild
  let spawnedPassword: string | undefined
  let fetchMock: ReturnType<
    typeof vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>
  >

  beforeEach(() => {
    vi.useFakeTimers()
    activeChild = new FakeProviderChild()
    spawnedPassword = undefined

    timerDelayMock.mockImplementation(
      (ms?: number, value?: unknown, options?: { signal?: AbortSignal }) =>
        new Promise((resolve, reject) => {
          const signal = options?.signal
          if (signal?.aborted) {
            reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'))
            return
          }
          const onAbort = (): void => {
            globalThis.clearTimeout(timer)
            reject(signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'))
          }
          const timer = globalThis.setTimeout(() => {
            signal?.removeEventListener('abort', onAbort)
            resolve(value)
          }, ms ?? 0)
          signal?.addEventListener('abort', onAbort, { once: true })
        })
    )

    createProviderSpawnSpec.mockImplementation((launch, baseEnv) => {
      spawnedPassword = baseEnv.OPENCODE_SERVER_PASSWORD
      return {
        program: launch.command,
        args: launch.args,
        command: launch.command,
        env: { ...baseEnv },
        cwd: launch.cwd ?? '/qa/project',
        detached: true,
        supervised: true,
        lifetime: 'one-shot',
        closeRequest: 'stdin-end-and-sigterm',
        stdinEndGraceMs: 1_000,
        sigtermGraceMs: 3_000
      }
    })

    spawnProviderProcess.mockImplementation(() => activeChild)

    stopSupervisedChildProcess.mockImplementation((child) => {
      child.emit('close', 0, null)
      return Promise.resolve({ root: 'exited', tree: null })
    })

    fetchMock = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('retries empty and partial /api/agent lists until a visible primary agent loads', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ location: { directory: '/qa/project' }, data: [] }))
      .mockResolvedValueOnce(
        jsonResponse({
          location: { directory: '/qa/project' },
          data: [
            { id: 'explore', mode: 'subagent' },
            { id: 'compaction', mode: 'primary', hidden: true }
          ]
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          location: { directory: '/qa/project' },
          data: [
            { unexpected: true },
            { id: 'explore', mode: 'subagent' },
            { id: 'compaction', mode: 'primary', hidden: true },
            { id: 'build', mode: 'primary', hidden: false }
          ]
        })
      )

    const probe = probeOpenCodeLaunchModelContext({
      executable: '/usr/local/bin/opencode',
      cwd: '/qa/project',
      env: {}
    })
    activeChild.stdout.write('server listening on http://127.0.0.1:43123\n')

    await vi.advanceTimersByTimeAsync(100)
    await vi.advanceTimersByTimeAsync(100)

    await expect(probe).resolves.toEqual({ primaryAgent: 'build' })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(spawnedPassword).toBeTruthy()
    const expectedAuth = `Basic ${Buffer.from(`opencode:${spawnedPassword ?? ''}`).toString('base64')}`
    for (const [input, init] of fetchMock.mock.calls) {
      const url = requestUrl(input)
      expect(url.pathname).toBe('/api/agent')
      expect(url.searchParams.get('location[directory]')).toBe('/qa/project')
      expect(authorizationHeader(init)).toBe(expectedAuth)
    }
    expect(stopSupervisedChildProcess).toHaveBeenCalledTimes(1)
  })

  it('keeps polling /api/agent even if stdout truncates after the listening line', async () => {
    fetchMock
      .mockImplementationOnce(() => {
        activeChild.stdout.write('x'.repeat(5_000))
        return Promise.resolve(jsonResponse({ location: { directory: '/qa/project' }, data: [] }))
      })
      .mockResolvedValueOnce(
        jsonResponse({
          location: { directory: '/qa/project' },
          data: [{ id: 'plan', mode: 'primary', hidden: false }]
        })
      )

    const probe = probeOpenCodeLaunchModelContext({
      executable: '/usr/local/bin/opencode',
      cwd: '/qa/project',
      env: {}
    })
    activeChild.stdout.write('server listening on http://127.0.0.1:43124\n')

    await vi.advanceTimersByTimeAsync(100)

    await expect(probe).resolves.toEqual({ primaryAgent: 'plan' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(stopSupervisedChildProcess).toHaveBeenCalledTimes(1)
  })

  it('fails fast without polling on permanent invalid responses', async () => {
    const invalidResponses = [
      () => jsonResponse({ location: { directory: '/other/project' }, data: [] }),
      () =>
        jsonResponse({
          location: { directory: '/qa/project' },
          data: [{ unexpected: true }, { id: '' }]
        }),
      () => jsonResponse({ unexpected: true }),
      () => jsonResponse({ error: 'internal error' }, 500)
    ]

    for (const createResponse of invalidResponses) {
      activeChild = new FakeProviderChild()
      fetchMock.mockReset()
      fetchMock.mockResolvedValueOnce(createResponse())
      stopSupervisedChildProcess.mockClear()

      const probe = probeOpenCodeLaunchModelContext({
        executable: '/usr/local/bin/opencode',
        cwd: '/qa/project',
        env: {}
      })
      let settled = false
      void probe.then(() => {
        settled = true
      })
      activeChild.stdout.write('server listening on http://127.0.0.1:43125\n')

      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(true)
      await expect(probe).resolves.toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(stopSupervisedChildProcess).toHaveBeenCalledTimes(1)
    }
  })

  it('aborts cleanly when options.signal cancels while /api/agent remains empty', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse({ location: { directory: '/qa/project' }, data: [] }))
    )
    const controller = new AbortController()

    const probe = probeOpenCodeLaunchModelContext({
      executable: '/usr/local/bin/opencode',
      cwd: '/qa/project',
      env: {},
      signal: controller.signal
    })
    let settled = false
    void probe.then(() => {
      settled = true
    })
    activeChild.stdout.write('server listening on http://127.0.0.1:43126\n')

    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(settled).toBe(false)

    controller.abort()

    await expect(probe).resolves.toBeNull()
    expect(stopSupervisedChildProcess).toHaveBeenCalledTimes(1)
  })

  it('stops polling when the child process exits before a primary agent appears', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ location: { directory: '/qa/project' }, data: [] })
    )

    const probe = probeOpenCodeLaunchModelContext({
      executable: '/usr/local/bin/opencode',
      cwd: '/qa/project',
      env: {}
    })
    let settled = false
    void probe.then(() => {
      settled = true
    })
    activeChild.stdout.write('server listening on http://127.0.0.1:43127\n')

    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(settled).toBe(false)

    activeChild.emit('exit', 1, null)
    await vi.advanceTimersByTimeAsync(0)

    expect(settled).toBe(true)
    await expect(probe).resolves.toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(stopSupervisedChildProcess).toHaveBeenCalledTimes(1)
  })

  it('aborts an in-flight /api/agent poll and ignores late responses after child exit', async () => {
    let inFlightSignal: AbortSignal | null | undefined
    let resolveSecondFetch: ((response: Response) => void) | undefined
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ location: { directory: '/qa/project' }, data: [] }))
      .mockImplementationOnce((_input, init) => {
        inFlightSignal = init?.signal
        return new Promise<Response>((resolve) => {
          resolveSecondFetch = resolve
        })
      })

    const probe = probeOpenCodeLaunchModelContext({
      executable: '/usr/local/bin/opencode',
      cwd: '/qa/project',
      env: {}
    })
    activeChild.stdout.write('server listening on http://127.0.0.1:43128\n')

    await vi.advanceTimersByTimeAsync(100)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(inFlightSignal?.aborted).toBe(false)

    activeChild.emit('exit', 1, null)
    expect(inFlightSignal?.aborted).toBe(true)

    resolveSecondFetch?.(
      jsonResponse({
        location: { directory: '/qa/project' },
        data: [{ id: 'build', mode: 'primary', hidden: false }]
      })
    )

    await expect(probe).resolves.toBeNull()
    expect(stopSupervisedChildProcess).toHaveBeenCalledTimes(1)
  })
})
