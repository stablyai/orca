import { performance } from 'node:perf_hooks'
import { notifyHostMemorySample } from '../../memory/host-memory-sample-tick'
import {
  registerBunAotHelperProbe,
  markBunAotHelperExited
} from '../../runtime/bun-aot-helper-session-health'
import {
  startBunAotHelperHealthProbe,
  resetBunAotRuntimeHealthForTests
} from '../../runtime/bun-aot-runtime-health'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AI_VAULT_SERVICE_RETIRE_TIMEOUT_MS,
  stopAiVaultServiceChild,
  retireAiVaultServiceChild
} from './session-scanner-service-client-state'
import { FakeChild, fakeProcess } from './session-scanner-service-fake-child.test-fixture'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetBunAotRuntimeHealthForTests()
})

describe('AI Vault service retirement', () => {
  it('lets a retiring service drain and give its WSL readers their EOF grace before killing it', () => {
    vi.useFakeTimers()
    const child = new FakeChild()
    retireAiVaultServiceChild(fakeProcess(child))
    expect(child.sent).toContainEqual({ type: 'shutdown' })

    vi.advanceTimersByTime(AI_VAULT_SERVICE_RETIRE_TIMEOUT_MS - 1)
    expect(child.killed).toBe(false)
    vi.advanceTimersByTime(1)
    expect(child.killed).toBe(true)
  })
})

it.skipIf(process.platform === 'win32')(
  'only polls the current scanner after retirement and a late cleanup',
  () => {
    vi.useFakeTimers()
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
    const visited: string[] = []
    function ready(name: string) {
      const child = fakeProcess(new FakeChild())
      const probe = startBunAotHelperHealthProbe('scanner', false)
      registerBunAotHelperProbe(child, probe)
      probe.markReady(process.pid, () => {
        visited.push(name)
        return true
      })
      return child
    }

    const first = ready('first')
    retireAiVaultServiceChild(first)
    clock.mockReturnValue(31 * 60_000)
    vi.advanceTimersByTime(31 * 60_000)
    notifyHostMemorySample()
    expect(visited).toEqual([])

    const replacement = ready('replacement')
    stopAiVaultServiceChild(first, false)
    markBunAotHelperExited(first)
    vi.advanceTimersByTime(60_000)
    clock.mockReturnValue(32 * 60_000)
    notifyHostMemorySample()
    expect(visited).toEqual(['replacement'])

    stopAiVaultServiceChild(replacement, false)
    notifyHostMemorySample()
    expect(visited).toEqual(['replacement'])
  }
)
