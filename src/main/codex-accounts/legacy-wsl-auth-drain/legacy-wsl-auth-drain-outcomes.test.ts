import { expect, it, vi } from 'vitest'
import { MARKER_PRESENT_EXIT } from './legacy-wsl-runtime-auth-drain-exit-codes'

const exitCodeByDistro: Record<string, number> = { done: MARKER_PRESENT_EXIT, broken: 1 }
vi.mock('../../wsl/execution/wsl-runner', () => ({
  runWslProcess: async ({ distro }: { distro: string }) => ({
    code: exitCodeByDistro[distro],
    stdout: '',
    stderr: 'inspect broke',
    timedOut: false
  })
}))

const { startLegacyWslRuntimeAuthDrain } = await import('./legacy-wsl-runtime-auth-drain')
const { legacyWslAuthDrainOutcomeCounts } = await import('./legacy-wsl-auth-drain-outcomes')

it('counts a distro already drained as nothing to drain, and a failed inspect as failed', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const drain = (distro: string) =>
    startLegacyWslRuntimeAuthDrain({
      distro,
      guestHomeLinuxPath: '/home/dev',
      legacyPanePresent: false,
      resolveDestination: () => null
    })

  await drain('done')
  await drain('broken')

  expect(legacyWslAuthDrainOutcomeCounts()).toEqual({
    nothing: 1,
    drained: 0,
    deferred: 0,
    failed: 1
  })
})
