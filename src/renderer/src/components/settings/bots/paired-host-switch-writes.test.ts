import { expect, it } from 'vitest'
import { pendingHostSwitchAccess, writeHostSwitch } from './paired-host-switch-writes'

it('shows a choice only while its write is on its way, and keeps the saved one when the host is offline', async () => {
  // What the shared read holds: the host last kept the switch off.
  let saved: string | null = 'dismissed'
  const shown = () => pendingHostSwitchAccess('runtime:env-wsl', 'env-s') ?? saved
  let settled = 0
  const offline = () => Promise.reject(new Error('host offline'))
  const deps = (write: () => Promise<void>) => ({
    write,
    saved: (access: string | null) => {
      saved = access
    },
    failed: () => {},
    settled: () => {
      settled += 1
    }
  })

  // On, then off before the first lands; both fail.
  const on = writeHostSwitch('runtime:env-wsl', 'env-s', true, deps(offline))
  expect(shown()).toBe('allowed')
  const off = writeHostSwitch('runtime:env-wsl', 'env-s', false, deps(offline))
  expect(shown()).toBe('dismissed')
  await Promise.all([on, off])
  expect(shown()).toBe('dismissed')
  expect(settled).toBe(1)

  // On while offline: back to what the host kept, never stuck on.
  await writeHostSwitch('runtime:env-wsl', 'env-s', true, deps(offline))
  expect(shown()).toBe('dismissed')

  // A write the host saved stays.
  await writeHostSwitch(
    'runtime:env-wsl',
    'env-s',
    true,
    deps(() => Promise.resolve())
  )
  expect(shown()).toBe('allowed')
})
