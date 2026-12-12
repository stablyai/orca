import { beforeEach, describe, expect, it, vi } from 'vitest'

const { runProcess } = vi.hoisted(() => ({ runProcess: vi.fn() }))
vi.mock('@orca/process-host', () => ({ runProcess }))

import { readNpmAgeGate } from './agent-cli-npm-age-gate'

// Fakes `npm config get <key>` output; a key missing from `values` prints as npm 11 does.
function npmPrints(values: Record<string, string>): void {
  runProcess.mockImplementation(async ({ args }: { args: string[] }) => ({
    code: 0,
    stdout: `${values[args[2]] ?? 'null'}\n`,
    stderr: '',
    timedOut: false
  }))
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe('readNpmAgeGate', () => {
  it('reads each age setting as npm prints it', async () => {
    npmPrints({ 'min-release-age': '30' })
    expect(await readNpmAgeGate({}, '/home')).toEqual({ days: 30, date: null })

    npmPrints({
      'min-release-age': 'undefined',
      before: 'Tue Nov 10 2026 08:00:00 GMT+0800 (Taiwan Standard Time)'
    })
    expect(await readNpmAgeGate({}, '/home')).toEqual({ days: null, date: '2026-11-10' })

    // Both are reported: npm's choice between them depends on where each is set.
    npmPrints({ 'min-release-age': '7', before: 'Tue Nov 10 2026 08:00:00 GMT+0800' })
    expect(await readNpmAgeGate({}, '/home')).toEqual({ days: 7, date: '2026-11-10' })

    npmPrints({ 'min-release-age': 'undefined' })
    expect(await readNpmAgeGate({}, '/home')).toBeNull()
    // Never `npm config list`.
    expect(new Set(runProcess.mock.calls.map(([spec]) => spec.args.join(' ')))).toEqual(
      new Set(['config get before', 'config get min-release-age'])
    )
  })

  it('names no setting when npm fails, hangs or is missing', async () => {
    runProcess.mockResolvedValue({ code: 1, stdout: '30', stderr: 'npm error', timedOut: false })
    expect(await readNpmAgeGate({}, '/home')).toBeNull()

    runProcess.mockResolvedValue({ code: null, stdout: '30', stderr: '', timedOut: true })
    expect(await readNpmAgeGate({}, '/home')).toBeNull()

    runProcess.mockRejectedValue(Object.assign(new Error('spawn npm ENOENT'), { code: 'ENOENT' }))
    expect(await readNpmAgeGate({}, '/home')).toBeNull()
  })
})
