import { afterEach, expect, it, vi } from 'vitest'
import { RUNTIME_IDLE_STOPPED_ERROR_CODE } from '../../../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { HOSTED_REVIEW_PROPERTIES_RUNTIME_CAPABILITY } from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import { clearRuntimeCompatibilityCache } from './runtime-compatibility-cache'
import { runtimeEnvironmentCapabilityProof } from './runtime-capability-proof'
import { createCompatibleRuntimeStatusResponse } from '../testing/runtime-compatibility-test-fixture'

afterEach(() => {
  vi.unstubAllGlobals()
  clearRuntimeCompatibilityCache()
})

it('shares one failed foreground probe across concurrent wake and non-wake callers after a background refusal', async () => {
  const countsFor = async (n: number, options?: { wake?: boolean }) => {
    clearRuntimeCompatibilityCache()
    const backgroundReply = Promise.withResolvers<unknown>()
    const foregroundReplies: ReturnType<typeof Promise.withResolvers<unknown>>[] = []
    const remoteCall = vi.fn(async ({ background }: { method: string; background?: boolean }) => {
      if (background) {
        return backgroundReply.promise
      }
      const reply = Promise.withResolvers<unknown>()
      foregroundReplies.push(reply)
      return reply.promise
    })
    vi.stubGlobal('window', { api: { runtimeEnvironments: { call: remoteCall } } })

    const settled = Promise.allSettled([
      runtimeEnvironmentCapabilityProof(
        'runtime:paired',
        HOSTED_REVIEW_PROPERTIES_RUNTIME_CAPABILITY,
        undefined,
        { background: true }
      ),
      ...Array.from({ length: n }, () =>
        runtimeEnvironmentCapabilityProof(
          'runtime:paired',
          HOSTED_REVIEW_PROPERTIES_RUNTIME_CAPABILITY,
          undefined,
          options
        )
      )
    ])

    backgroundReply.resolve({
      id: 'status',
      ok: false,
      error: { code: RUNTIME_IDLE_STOPPED_ERROR_CODE, message: 'Host is idle' }
    })
    await vi.waitFor(() => expect(foregroundReplies.length).toBeGreaterThanOrEqual(1))
    // Resolve every foreground probe that starts so a regression does not hang the test.
    while (foregroundReplies.length > 0) {
      foregroundReplies.shift()!.resolve({
        id: 'status',
        ok: false,
        error: { code: 'runtime.offline', message: 'Host is offline' }
      })
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }

    const [bgResult, ...callerResults] = await settled
    expect(bgResult.status).toBe('rejected')
    expect(callerResults.every((result) => result.status === 'rejected')).toBe(true)
    return remoteCall.mock.calls.filter(([request]) => request.method === 'status.get').length
  }

  expect([
    await countsFor(1, { wake: true }),
    await countsFor(5, { wake: true }),
    await countsFor(50, { wake: true })
  ]).toEqual([2, 2, 2])
  expect([await countsFor(1), await countsFor(5), await countsFor(50)]).toEqual([2, 2, 2])
})

it('still lets a wake caller reprobe when a joined non-wake sibling hits an idle-stop refusal', async () => {
  const backgroundReply = Promise.withResolvers<unknown>()
  const foregroundReply = Promise.withResolvers<unknown>()
  const remoteCall = vi.fn(
    async ({ background, wake }: { method: string; background?: boolean; wake?: boolean }) => {
      if (background) {
        return backgroundReply.promise
      }
      if (!wake) {
        return foregroundReply.promise
      }
      return createCompatibleRuntimeStatusResponse('woken-runtime')
    }
  )
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call: remoteCall } } })

  const backgroundProbe = expect(
    runtimeEnvironmentCapabilityProof(
      'runtime:paired',
      HOSTED_REVIEW_PROPERTIES_RUNTIME_CAPABILITY,
      undefined,
      { background: true }
    )
  ).rejects.toThrow('Host is idle')
  const nonWakeCaller = expect(
    runtimeEnvironmentCapabilityProof('runtime:paired', HOSTED_REVIEW_PROPERTIES_RUNTIME_CAPABILITY)
  ).rejects.toThrow('Host is idle')
  const wakeCaller = expect(
    runtimeEnvironmentCapabilityProof(
      'runtime:paired',
      HOSTED_REVIEW_PROPERTIES_RUNTIME_CAPABILITY,
      undefined,
      { wake: true }
    )
  ).resolves.toMatchObject({
    supported: true,
    runtimeId: 'woken-runtime'
  })

  backgroundReply.resolve({
    id: 'status',
    ok: false,
    error: { code: RUNTIME_IDLE_STOPPED_ERROR_CODE, message: 'Host is idle' }
  })
  await vi.waitFor(() => expect(remoteCall).toHaveBeenCalledTimes(2))
  foregroundReply.resolve({
    id: 'status',
    ok: false,
    error: { code: RUNTIME_IDLE_STOPPED_ERROR_CODE, message: 'Host is idle' }
  })

  await Promise.all([backgroundProbe, nonWakeCaller, wakeCaller])
  expect(
    remoteCall.mock.calls.map(([req]) => ({ background: req.background, wake: req.wake }))
  ).toEqual([
    { background: true, wake: false },
    { background: undefined, wake: undefined },
    { background: undefined, wake: true }
  ])
})
