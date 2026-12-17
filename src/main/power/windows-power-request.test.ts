import { describe, expect, it, vi } from 'vitest'
import { holdWindowsAwake } from './windows-power-request'

const SYSTEM = 1
const DISPLAY = 2
const EXECUTION = 4

function requestedTypes(modernStandby: boolean | null, keepScreenOn = false): number {
  let requested = 0
  const release = holdWindowsAwake('test', {
    keepScreenOn,
    loadAddon: () => ({
      POWER_REQUEST_SYSTEM: SYSTEM,
      POWER_REQUEST_DISPLAY: DISPLAY,
      POWER_REQUEST_EXECUTION: EXECUTION,
      isModernStandbyCapable: () => modernStandby,
      acquirePowerRequest: (_reason, types) => {
        requested = types
        return { __brand: 'OrcaPowerRequest' }
      },
      releasePowerRequest: () => {}
    })
  })
  release?.()
  return requested
}

type LoadAddon = NonNullable<NonNullable<Parameters<typeof holdWindowsAwake>[1]>['loadAddon']>

async function fallbackTypeAfterFailure(
  loadAddon: LoadAddon
): Promise<'prevent-app-suspension' | 'prevent-display-sleep'> {
  vi.resetModules()
  const mod = await import('./windows-power-request')
  const release = mod.holdWindowsAwake('test', {
    logger: { warn: vi.fn() },
    loadAddon
  })
  expect(release).toBeNull()
  return mod.windowsFallbackBlockerType()
}

describe('holdWindowsAwake', () => {
  // Display-only let disconnected RDP hosts sleep (#63214); execution-only let Modern Standby laptops sleep (#68750).
  it('always holds a system request and adds the display only where standby follows the screen', () => {
    expect(requestedTypes(false)).toBe(SYSTEM | EXECUTION)
    expect(requestedTypes(true)).toBe(SYSTEM | EXECUTION | DISPLAY)
    expect(requestedTypes(null)).toBe(SYSTEM | EXECUTION | DISPLAY)
    expect(requestedTypes(false, true)).toBe(SYSTEM | EXECUTION | DISPLAY)
  })

  it('falls back to prevent-app-suspension unless the addon confirms Modern Standby', async () => {
    // Addon binary fails to load (require throws or first native call throws).
    expect(
      await fallbackTypeAfterFailure(() => {
        throw new Error('addon missing')
      })
    ).toBe('prevent-app-suspension')

    expect(
      await fallbackTypeAfterFailure(() => ({
        POWER_REQUEST_SYSTEM: SYSTEM,
        POWER_REQUEST_DISPLAY: DISPLAY,
        POWER_REQUEST_EXECUTION: EXECUTION,
        isModernStandbyCapable: () => {
          throw new Error('binary missing')
        },
        acquirePowerRequest: () => {
          throw new Error('unreachable')
        },
        releasePowerRequest: () => {}
      }))
    ).toBe('prevent-app-suspension')

    // Addon loads on S3, Modern Standby, or unreadable capabilities and acquirePowerRequest fails.
    const failingAcquire =
      (modernStandby: boolean | null): LoadAddon =>
      () => ({
        POWER_REQUEST_SYSTEM: SYSTEM,
        POWER_REQUEST_DISPLAY: DISPLAY,
        POWER_REQUEST_EXECUTION: EXECUTION,
        isModernStandbyCapable: () => modernStandby,
        acquirePowerRequest: () => {
          throw new Error('PowerSetRequest failed')
        },
        releasePowerRequest: () => {}
      })

    expect(await fallbackTypeAfterFailure(failingAcquire(false))).toBe('prevent-app-suspension')
    expect(await fallbackTypeAfterFailure(failingAcquire(true))).toBe('prevent-display-sleep')
    expect(await fallbackTypeAfterFailure(failingAcquire(null))).toBe('prevent-app-suspension')

    // Once Modern Standby is confirmed, a later unreadable or throwing check must not downgrade fallback.
    vi.resetModules()
    const mod = await import('./windows-power-request')
    const logger = { warn: vi.fn() }
    const release = mod.holdWindowsAwake('test', {
      logger,
      loadAddon: () => ({
        POWER_REQUEST_SYSTEM: SYSTEM,
        POWER_REQUEST_DISPLAY: DISPLAY,
        POWER_REQUEST_EXECUTION: EXECUTION,
        isModernStandbyCapable: () => true,
        acquirePowerRequest: () => ({ __brand: 'OrcaPowerRequest' }),
        releasePowerRequest: () => {}
      })
    })
    release?.()
    expect(mod.holdWindowsAwake('test', { logger, loadAddon: failingAcquire(null) })).toBeNull()
    expect(mod.windowsFallbackBlockerType()).toBe('prevent-display-sleep')
    expect(
      mod.holdWindowsAwake('test', {
        logger,
        loadAddon: () => {
          throw new Error('later failure')
        }
      })
    ).toBeNull()
    expect(mod.windowsFallbackBlockerType()).toBe('prevent-display-sleep')
  })

  it('fires onDisplayRefused on S3 only when DISPLAY was requested and skips DISPLAY on omitDisplay', () => {
    const logger = { warn: vi.fn() }
    const requested: number[] = []
    const onDisplayRefused = vi.fn()
    const run = (opts: Parameters<typeof holdWindowsAwake>[1], failAll = false) =>
      holdWindowsAwake('t', {
        logger,
        onDisplayRefused,
        loadAddon: () => ({
          POWER_REQUEST_SYSTEM: SYSTEM,
          POWER_REQUEST_DISPLAY: DISPLAY,
          POWER_REQUEST_EXECUTION: EXECUTION,
          isModernStandbyCapable: () => false,
          acquirePowerRequest: (_r, types) => {
            requested.push(types)
            if (failAll || types & DISPLAY) {
              throw new Error('refused')
            }
            return { __brand: 'OrcaPowerRequest' }
          },
          releasePowerRequest: () => {}
        }),
        ...opts
      })
    expect(run({ keepScreenOn: true })).toBeNull()
    run({ keepScreenOn: true, omitDisplay: true })?.()
    expect(run({ keepScreenOn: false }, true)).toBeNull()
    expect(onDisplayRefused).toHaveBeenCalledTimes(1)
    expect(requested).toEqual([
      SYSTEM | EXECUTION | DISPLAY,
      SYSTEM | EXECUTION,
      SYSTEM | EXECUTION
    ])
  })
})
