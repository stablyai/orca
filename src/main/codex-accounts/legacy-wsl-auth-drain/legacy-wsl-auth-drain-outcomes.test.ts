import { expect, it, vi } from 'vitest'
import {
  LEGACY_HOME_ABSENT_EXIT,
  MARKER_PRESENT_EXIT
} from './legacy-wsl-runtime-auth-drain-exit-codes'
import { INSPECT_STARTED_MARKER } from './legacy-wsl-runtime-auth-drain-scripts'

const INSPECTED = `${INSPECT_STARTED_MARKER}\n${Buffer.from('{}').toString('base64')}\nmissing`
// Each distro's wsl.exe results in call order: inspect, apply or finalize, then the recovery inspect.
const runsByDistro: Record<string, { code: number; stdout?: string }[]> = {
  done: [{ code: MARKER_PRESENT_EXIT }],
  broken: [{ code: 1 }],
  recovered: [{ code: 0, stdout: INSPECTED }, { code: 1 }, { code: MARKER_PRESENT_EXIT }],
  unfinalized: [{ code: LEGACY_HOME_ABSENT_EXIT }, { code: 1 }]
}
const countsAtEachStep: unknown[] = []
vi.mock('../../wsl/execution/wsl-runner', () => ({
  runWslProcess: async ({ distro }: { distro: string }) => {
    countsAtEachStep.push(legacyWslAuthDrainOutcomeCounts())
    return {
      stdout: '',
      ...runsByDistro[distro].shift(),
      stderr: 'step broke',
      timedOut: false
    }
  }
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

it('never counts a distro as nothing to drain while its finalize can still fail', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const before = legacyWslAuthDrainOutcomeCounts()
  countsAtEachStep.length = 0

  await startLegacyWslRuntimeAuthDrain({
    distro: 'unfinalized',
    guestHomeLinuxPath: '/home/dev',
    legacyPanePresent: false,
    resolveDestination: () => null
  })

  expect(countsAtEachStep).toEqual([before, before])
  expect(legacyWslAuthDrainOutcomeCounts()?.failed).toBe((before?.failed ?? 0) + 1)
})
