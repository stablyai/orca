import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AI_VAULT_SERVICE_RETIRE_TIMEOUT_MS,
  retireAiVaultServiceChild
} from './session-scanner-service-client-state'
import { FakeChild, fakeProcess } from './session-scanner-service-fake-child.test-fixture'

afterEach(() => {
  vi.useRealTimers()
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
