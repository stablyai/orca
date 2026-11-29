import { expect, it } from 'vitest'
import { getResourceMemoryBar } from './resource-usage-popover-summary'

const GiB = 1024 ** 3
const split = {
  orca: { memory: 9 * GiB },
  agents: { memory: 4.5 * GiB },
  yourProcesses: { memory: 4.5 * GiB }
}

it('scales tracked memory against physical RAM', () => {
  expect(getResourceMemoryBar(split, 36 * GiB)).toEqual({
    trackedBytes: 18 * GiB,
    hostBytes: 36 * GiB,
    widths: { orca: 25, agents: 12.5, yourProcesses: 12.5 }
  })
})

it('uses the tracked sum for scale when physical RAM is unavailable or exceeded', () => {
  for (const host of [undefined, 0, -1, Number.NaN, 12 * GiB]) {
    const bar = getResourceMemoryBar(split, host)
    expect(bar.hostBytes).toBe(host === 12 * GiB ? 12 * GiB : 0)
    expect(bar.widths).toEqual({ orca: 50, agents: 25, yourProcesses: 25 })
  }
})

it('leaves the track empty when there is no tracked memory', () => {
  expect(
    getResourceMemoryBar({
      orca: { memory: 0 },
      agents: { memory: -100 },
      yourProcesses: { memory: Number.NaN }
    }).widths
  ).toEqual({ orca: 0, agents: 0, yourProcesses: 0 })
})
