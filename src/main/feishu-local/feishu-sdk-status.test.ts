import { expect, it } from 'vitest'
import { FeishuHostError } from './feishu-cli-status'
import { feishuSdkProblem } from './feishu-sdk-status'

it('names the SDK failure the owner must fix, and keeps unknown failures retryable', () => {
  expect(feishuSdkProblem({ response: { data: { code: 99991672 } } })).toBe('permission')
  expect(
    feishuSdkProblem(new Error('pullConnectConfig failed: code=230027, msg=Access denied'))
  ).toBe('permission')
  expect(
    feishuSdkProblem(new Error('pullConnectConfig failed: im.message.receive_v1 not subscribed'))
  ).toBe('subscription')
  expect(feishuSdkProblem(new FeishuHostError('permission'))).toBe('permission')
  expect(feishuSdkProblem(new Error('WebSocket connect failed'))).toBe('retrying')
  expect(feishuSdkProblem(undefined)).toBe('retrying')
})
