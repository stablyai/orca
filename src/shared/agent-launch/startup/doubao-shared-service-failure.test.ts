import { expect, it } from 'vitest'
import { isDoubaoSharedServiceFailure } from './doubao-shared-service-failure'

it('recognizes Doubao service failures in provider output without matching explanatory prose', () => {
  expect(
    isDoubaoSharedServiceFailure('service_unavailable: 尚未完成连接就与共享服务断开，请重试')
  ).toBe(true)
  expect(isDoubaoSharedServiceFailure('Error: 无法启动主任务')).toBe(true)
  expect(isDoubaoSharedServiceFailure('Diagnostic help for service_unavailable')).toBe(false)
})
