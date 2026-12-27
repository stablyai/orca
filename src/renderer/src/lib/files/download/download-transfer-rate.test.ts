import { expect, it } from 'vitest'
import {
  createDownloadTransferRate,
  formatDownloadElapsed,
  formatDownloadRemaining
} from './download-transfer-rate'

it('has no speed until a second of data has arrived', () => {
  const rate = createDownloadTransferRate(0)
  expect(rate.bytesPerSecond()).toBeNull()
  rate.record(500, 1_000)
  expect(rate.bytesPerSecond()).toBeNull()
  rate.record(1_000, 2_000)
  expect(rate.bytesPerSecond()).toBe(2_000)
})

it('follows a speed change once the old samples leave the window', () => {
  const rate = createDownloadTransferRate(0)
  let bytes = 0
  for (let second = 1; second <= 40; second += 1) {
    bytes += second <= 20 ? 1_000 : 100
    rate.record(second * 1_000, bytes)
  }
  expect(rate.bytesPerSecond()).toBe(100)
})

it('still measures chunks that arrive further apart than the window', () => {
  const rate = createDownloadTransferRate(0)
  rate.record(20_000, 20_000)
  rate.record(40_000, 60_000)
  expect(rate.bytesPerSecond()).toBe(2_000)
})

it.each([
  [0, '0s'],
  [59_999, '59s'],
  [75_000, '1m 15s'],
  [7_500_000, '2h 05m']
])('formats %i ms elapsed as %s', (ms, label) => {
  expect(formatDownloadElapsed(ms)).toBe(label)
})

it.each([
  [10, '1s'],
  [59_001, '1m'],
  [150_000, '3m'],
  [3_599_000, '1h 00m'],
  [7_500_000, '2h 05m']
])('formats %i ms remaining as %s', (ms, label) => {
  expect(formatDownloadRemaining(ms)).toBe(label)
})
