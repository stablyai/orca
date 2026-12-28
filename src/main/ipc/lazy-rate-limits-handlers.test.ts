import { describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { RateLimitService } from '../rate-limits/service/rate-limit-service'
import type { CodexAccountService } from '../codex-accounts/service'
import type { IpcHandleListener, IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { registerLazyRateLimitHandlers } from './lazy-rate-limits-handlers'

describe('registerLazyRateLimitHandlers', () => {
  it('registers and dispatches the Ollama refresh handler through the lazy IPC group', async () => {
    const handlers = new Map<string, IpcHandleListener>()
    const registrar: IpcHandleRegistrar = {
      handle: (channel, listener) => handlers.set(channel, listener)
    }
    const rateLimits = new RateLimitService()
    const expectedState = await rateLimits.getState()
    const refreshOllama = vi.spyOn(rateLimits, 'refreshOllama').mockResolvedValue(expectedState)
    const codexAccounts = {
      consumeCurrentRateLimitResetCredit: vi.fn()
    } satisfies Pick<CodexAccountService, 'consumeCurrentRateLimitResetCredit'>

    registerLazyRateLimitHandlers(
      rateLimits,
      codexAccounts,
      () => getDefaultSettings(process.cwd()),
      registrar
    )

    const listener = handlers.get('rateLimits:refreshOllama')
    expect(listener).toBeDefined()
    if (!listener) {
      throw new Error('Ollama refresh channel was not registered')
    }

    await expect(Reflect.apply(listener, undefined, [])).resolves.toEqual(expectedState)
    expect(refreshOllama).toHaveBeenCalledOnce()
  })
})
