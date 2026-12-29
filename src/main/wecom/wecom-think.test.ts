import { describe, expect, it } from 'vitest'
import { utf8Bytes } from '#shared/connector-bot-wecom-contract'
import {
  stripWecomThinkTags,
  wecomAnswerFrame,
  wecomThinkFrame,
  wecomThinkText
} from './wecom-think'

describe('WeCom thinking block', () => {
  it('opens empty and never carries more than one block', () => {
    expect(wecomThinkFrame('')).toBe('<think></think>')
    expect(wecomThinkFrame('Reading <think>a file</think>')).toBe('<think>Reading a file</think>')
    expect(wecomAnswerFrame('Reading a file', 'The answer')).toBe(
      '<think>Reading a file</think>\n\nThe answer'
    )
    expect(wecomAnswerFrame('Reading', '<think>no</think>The answer')).toBe(
      '<think>Reading</think>\n\nnoThe answer'
    )
    expect(wecomAnswerFrame('', '<think>no</think>The answer')).toBe('noThe answer')
  })

  it('clips a long thinking process without cutting a character', () => {
    const cjk = '企'.repeat(1_000)
    const frame = wecomThinkFrame(cjk)
    expect(utf8Bytes(frame)).toBeLessThanOrEqual(1_024)
    expect(frame.startsWith('<think>')).toBe(true)
    expect(frame.endsWith('</think>')).toBe(true)
    expect(frame.match(/<think>/g)).toHaveLength(1)
    const answer = wecomAnswerFrame(cjk, 'Answer')
    expect(answer.match(/<think>/g)).toHaveLength(1)
    expect(answer.endsWith('Answer')).toBe(true)
    expect(utf8Bytes(answer)).toBeLessThanOrEqual(20_480)
  })

  it('drops a batch that looks like it holds a secret', () => {
    expect(wecomThinkText('Reading api_key=super-secret-value')).toBe('')
    expect(wecomThinkFrame('Reading api_key=super-secret-value')).toBe('<think></think>')
  })

  it('strips tags from text sent outside the stream', () => {
    expect(stripWecomThinkTags('<think>hidden</think>Answer')).toBe('hiddenAnswer')
  })
})
