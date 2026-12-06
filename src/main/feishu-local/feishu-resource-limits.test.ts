import { expect, it } from 'vitest'
import {
  FEISHU_BUSY_NOTICE_INTERVAL_MS,
  FEISHU_MAX_SENDER_MESSAGES_PER_MINUTE,
  FEISHU_SENDER_WINDOW_MS,
  feishuBusyNoticeDue,
  feishuSenderRate
} from './feishu-resource-limits'

it('limits each sender to the fixed one-minute window and resets at its edge', () => {
  let rate = feishuSenderRate(undefined, 1_000)
  for (let count = 1; count < FEISHU_MAX_SENDER_MESSAGES_PER_MINUTE; count += 1) {
    expect(rate.allowed).toBe(true)
    rate = feishuSenderRate(rate.rate, 1_000 + count)
  }
  expect(rate.allowed).toBe(true)
  expect(feishuSenderRate(rate.rate, 2_000).allowed).toBe(false)
  expect(feishuSenderRate(rate.rate, 1_000 + FEISHU_SENDER_WINDOW_MS).allowed).toBe(true)
})

it('sends at most one busy notice per interval', () => {
  expect(feishuBusyNoticeDue(undefined, 10_000)).toBe(true)
  expect(feishuBusyNoticeDue(10_000, 10_000 + FEISHU_BUSY_NOTICE_INTERVAL_MS - 1)).toBe(false)
  expect(feishuBusyNoticeDue(10_000, 10_000 + FEISHU_BUSY_NOTICE_INTERVAL_MS)).toBe(true)
})
