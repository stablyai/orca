import { win32 as pathWin32 } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WslRuntime from './codex-hook-wsl-runtime'
import type * as TrustCleanup from '../../trust/hooks/codex-hook-trust-cleanup'
import type * as WslPlan from './codex-wsl-hook-install-plan'
import type { WslCanonicalPathSettlement } from './codex-wsl-hook-install-plan'

const mocks = vi.hoisted(() => ({
  distroBlocked: vi.fn<(distro: string) => Promise<boolean>>(),
  installWslRuntime: vi.fn(),
  removeStaleWslTrust: vi.fn(),
  createWslPlan: vi.fn()
}))

vi.mock('./codex-hook-wsl-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof WslRuntime>()
  return {
    ...actual,
    isWslHookDistroBlocked: (...args: [string]) => mocks.distroBlocked(...args),
    installManagedHooksIntoWslRuntime: (...args: unknown[]) => mocks.installWslRuntime(...args)
  }
})

vi.mock('../../trust/hooks/codex-hook-trust-cleanup', async (importOriginal) => {
  const actual = await importOriginal<typeof TrustCleanup>()
  return {
    ...actual,
    removeStaleWslRuntimeManagedHookTrustEntries: (...args: unknown[]) =>
      mocks.removeStaleWslTrust(...args)
  }
})

vi.mock('./codex-wsl-hook-install-plan', async (importOriginal) => {
  const actual = await importOriginal<typeof WslPlan>()
  return {
    ...actual,
    createCodexWslRuntimeHookInstallPlan: (...args: unknown[]) => mocks.createWslPlan(...args)
  }
})

import { CodexHookService } from './codex-hook-service-implementation'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'

async function flushAsyncTurns(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

describe('CodexHookService WSL stale cleanup lock revalidation', () => {
  const runtimeHome = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\.local\\share\\orca\\codex-accounts\\a'
  const tomlPath = pathWin32.join(runtimeHome, 'config.toml')

  beforeEach(() => {
    mocks.distroBlocked.mockReset()
    mocks.installWslRuntime.mockReset()
    mocks.removeStaleWslTrust.mockReset()
    mocks.createWslPlan.mockReset()
  })

  it('skips queued stale-trust removal when a newer install superseded its generation', async () => {
    const callbacks: ((settlement: WslCanonicalPathSettlement) => void)[] = []
    mocks.createWslPlan.mockImplementation(
      (
        _home: string,
        _target: unknown,
        _resolve: unknown,
        onSettled?: (s: WslCanonicalPathSettlement) => void
      ) => {
        if (onSettled) {
          callbacks.push(onSettled)
        }
        return {
          wslDistro: 'Ubuntu',
          tomlPath,
          trustConfigPath: '/home/dev/.local/share/orca/codex-accounts/a/hooks.json'
        }
      }
    )
    mocks.installWslRuntime
      .mockResolvedValueOnce({
        agent: 'codex',
        state: 'error',
        configPath: '',
        managedHooksPresent: false,
        detail: 'failed'
      })
      .mockResolvedValueOnce({
        agent: 'codex',
        state: 'installed',
        configPath: '',
        managedHooksPresent: true,
        detail: null
      })
    mocks.distroBlocked.mockResolvedValue(false)

    const service = new CodexHookService()
    await service.installForRuntimeHome(runtimeHome, { runtime: 'wsl', wslDistro: 'Ubuntu' })
    expect(callbacks).toHaveLength(1)

    const releaseLock = Promise.withResolvers<void>()
    const lockEntered = Promise.withResolvers<void>()
    const holder = runExclusivelyForCodexTrustConfig(tomlPath, async () => {
      lockEntered.resolve()
      await releaseLock.promise
    })
    await lockEntered.promise

    // Queue generation A's stale-trust removal behind the active config lock.
    callbacks[0]({ status: 'missing' })
    await flushAsyncTurns()

    // Start generation B while A is queued, advancing the home's reconciliation generation.
    await service.installForRuntimeHome(runtimeHome, { runtime: 'wsl', wslDistro: 'Ubuntu' })
    releaseLock.resolve()
    await holder
    await flushAsyncTurns()

    expect(mocks.removeStaleWslTrust).not.toHaveBeenCalled()
  })

  it('skips queued stale-trust removal when the WSL distro stops while waiting for the lock', async () => {
    let settledCallback: ((settlement: WslCanonicalPathSettlement) => void) | undefined
    mocks.createWslPlan.mockImplementation(
      (
        _home: string,
        _target: unknown,
        _resolve: unknown,
        onSettled?: (s: WslCanonicalPathSettlement) => void
      ) => {
        settledCallback = onSettled
        return {
          wslDistro: 'Ubuntu',
          tomlPath,
          trustConfigPath: '/home/dev/.local/share/orca/codex-accounts/a/hooks.json'
        }
      }
    )
    mocks.installWslRuntime.mockResolvedValueOnce({
      agent: 'codex',
      state: 'error',
      configPath: '',
      managedHooksPresent: false,
      detail: 'failed'
    })
    let blocked = false
    mocks.distroBlocked.mockImplementation(async () => blocked)

    const service = new CodexHookService()
    await service.installForRuntimeHome(runtimeHome, { runtime: 'wsl', wslDistro: 'Ubuntu' })

    const releaseLock = Promise.withResolvers<void>()
    const lockEntered = Promise.withResolvers<void>()
    const holder = runExclusivelyForCodexTrustConfig(tomlPath, async () => {
      lockEntered.resolve()
      await releaseLock.promise
    })
    await lockEntered.promise

    settledCallback!({ status: 'missing' })
    await flushAsyncTurns()

    // Distro stops before cleanup acquires the config lock.
    blocked = true
    releaseLock.resolve()
    await holder
    await flushAsyncTurns()

    expect(mocks.removeStaleWslTrust).not.toHaveBeenCalled()
  })
})
