import { expect, it, vi } from 'vitest'
import { MARKER_PRESENT_EXIT } from './legacy-wsl-runtime-auth-drain-exit-codes'
import { INSPECT_STARTED_MARKER } from './legacy-wsl-runtime-auth-drain-scripts'

const INSPECTED = `${INSPECT_STARTED_MARKER}\n${Buffer.from('{}').toString('base64')}\nmissing`
// Each distro's wsl.exe results in call order: inspect, then apply, then the recovery inspect.
const runsByDistro: Record<string, { code: number; stdout?: string }[]> = {
  done: [{ code: MARKER_PRESENT_EXIT }],
  broken: [{ code: 1 }],
  recovered: [{ code: 0, stdout: INSPECTED }, { code: 1 }, { code: MARKER_PRESENT_EXIT }]
}
vi.mock('../../wsl/execution/wsl-runner', () => ({
  runWslProcess: async ({ distro }: { distro: string }) => ({
    stdout: '',
    ...runsByDistro[distro].shift(),
    stderr: 'step broke',
    timedOut: false
  })
}))

const { startLegacyWslRuntimeAuthDrain } = await import('./legacy-wsl-runtime-auth-drain')
const { legacyWslAuthDrainOutcomeCounts } = await import('./legacy-wsl-auth-drain-outcomes')

it('counts nothing to drain, a failed inspect, and an apply whose recovery finds the marker', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const drain = (distro: string) =>
    startLegacyWslRuntimeAuthDrain({
      distro,
      guestHomeLinuxPath: '/home/dev',
      legacyPanePresent: false,
      resolveDestination: () => ({ linuxHomePath: '/home/dev/.codex', authContents: '{}' })
    })

  await drain('done')
  await drain('broken')
  await drain('recovered')

  expect(legacyWslAuthDrainOutcomeCounts()).toEqual({
    nothing: 1,
    drained: 1,
    deferred: 0,
    failed: 1
  })
})
