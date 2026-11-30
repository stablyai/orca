import { describe, expect, it, vi } from 'vitest'
import { readDarwinHelperFootprints, type FootprintSource } from './darwin-process-footprint'

const helper: FootprintSource = {
  program: '/Applications/Orca.app/Contents/MacOS/orca-process-footprint',
  args: [],
  refreshMs: 0,
  parse: () => new Map()
}
const top: FootprintSource = { ...helper, program: '/usr/bin/top' }

describe('readDarwinHelperFootprints', () => {
  it('runs the bundled helper once in its own run', async () => {
    const footprints = new Map([[10, 400]])
    const run = vi.fn(() => Promise.resolve(footprints))
    await expect(readDarwinHelperFootprints(() => Promise.resolve(helper), run)).resolves.toBe(
      footprints
    )
    expect(run).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith(helper)
  })

  it('never falls back to top when only top is available', async () => {
    const run = vi.fn(() => Promise.resolve(new Map([[10, 400]])))
    await expect(readDarwinHelperFootprints(() => Promise.resolve(top), run)).resolves.toBeNull()
    expect(run).not.toHaveBeenCalled()
  })

  it('reports a failed or timed-out helper run as unavailable', async () => {
    const run = vi.fn(() => Promise.resolve(null))
    await expect(readDarwinHelperFootprints(() => Promise.resolve(helper), run)).resolves.toBeNull()
  })
})
