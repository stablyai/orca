import { describe, expect, it } from 'vitest'
import { classifyNativeChatWorkIntent } from './native-chat-work-intent'

describe('native chat Work intent', () => {
  it('recognizes explicit execution language', () => {
    expect(classifyNativeChatWorkIntent('执行这个方案')).toMatchObject({ kind: 'execute' })
    expect(classifyNativeChatWorkIntent('没问题，直接做')).toMatchObject({ kind: 'execute' })
  })
  it('keeps discussion language from creating work', () => {
    expect(classifyNativeChatWorkIntent('我们聊聊这个方案')).toEqual({ kind: 'discuss' })
  })
  it('does not guess on neutral text', () => {
    expect(classifyNativeChatWorkIntent('这个方案怎么样')).toEqual({ kind: 'unknown' })
  })
})
