import { describe, expect, it } from 'vitest'
import {
  cpuUsageBetween,
  parseLinuxBattery,
  parsePmsetBattery,
  parseWindowsBattery,
  sampleCpuTimes
} from './system-stats'

describe('battery parsers', () => {
  it('reads pmset on battery, on AC, and on a Mac without a battery', () => {
    expect(
      parsePmsetBattery(
        "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=25428067)\t8%; discharging; 1:06 remaining present: true\n\tBattery Warning: Early\n"
      )
    ).toEqual({ percent: 8, pluggedIn: false })
    expect(
      parsePmsetBattery(
        "Now drawing from 'AC Power'\n -InternalBattery-0 (id=4653155)\t100%; charged; 0:00 remaining present: true\n"
      )
    ).toEqual({ percent: 100, pluggedIn: true })
    expect(parsePmsetBattery("Now drawing from 'AC Power'\n")).toBeNull()
  })

  it('reads Win32_Battery JSON and treats discharging statuses as unplugged', () => {
    expect(parseWindowsBattery('{"EstimatedChargeRemaining":87,"BatteryStatus":2}\r\n')).toEqual({
      percent: 87,
      pluggedIn: true
    })
    expect(parseWindowsBattery('{"EstimatedChargeRemaining":40,"BatteryStatus":1}')).toEqual({
      percent: 40,
      pluggedIn: false
    })
    expect(parseWindowsBattery('')).toBeNull()
  })

  it('reads Linux power_supply files', () => {
    expect(parseLinuxBattery('55\n', 'Discharging\n')).toEqual({ percent: 55, pluggedIn: false })
    expect(parseLinuxBattery('100\n', 'Not charging\n')).toEqual({ percent: 100, pluggedIn: true })
    expect(parseLinuxBattery('', 'Full')).toBeNull()
  })
})

describe('cpu usage', () => {
  const core = (user: number, idle: number) => ({
    model: 'x',
    speed: 0,
    times: { user, nice: 0, sys: 0, idle, irq: 0 }
  })

  it('is the busy share of the time between two samples, across all cores', () => {
    const before = sampleCpuTimes([core(100, 900), core(100, 900)], 0)!
    const after = sampleCpuTimes([core(400, 1600), core(100, 1900)], 1_000)!
    // 300 busy of 2000 elapsed ticks.
    expect(cpuUsageBetween(before, after)).toBe(15)
  })

  it('reports unknown when no time passed or the host lists no cores', () => {
    const sample = sampleCpuTimes([core(100, 900)], 0)!
    expect(cpuUsageBetween(sample, sample)).toBeNull()
    expect(sampleCpuTimes([], 0)).toBeNull()
  })
})
