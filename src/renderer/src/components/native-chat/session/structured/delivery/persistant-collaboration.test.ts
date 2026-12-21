import { expect, test } from 'vitest'
import { withCollaborationHint } from './persistant-collaboration'

test('only direct execution requests consult the work context, including on retry', () => {
  const forbidden = () => {
    throw new Error('unexpected context lookup')
  }
  for (const text of [
    '我们先聊聊 OY 的商业化',
    '可以，没问题',
    '请执行这个方案吗？',
    '开始并行推进之前先讨论',
    '先别执行',
    '请修复这里，但不要并行',
    '执行方案有什么问题',
    '执行结果',
    '实现思路',
    '请执行“删除”是什么意思',
    '请修复：如果合适再做',
    '开始并行推进\n> 转述',
    '/plan 去做吧',
    '【决策】执行吧'
  ]) {
    expect(withCollaborationHint(text, forbidden)).toBe(text)
  }
  for (const text of [
    '对啊，这才是我想要的，开始多代理并行推进第二版吧！',
    '可以，没问题，开始多代理并行推进 P1 吧！',
    '按照这个方案去做吧',
    '请修复 OY 开发分支的回归',
    '执行'
  ]) {
    expect(withCollaborationHint(text, () => false)).toBe(text)
    const result = withCollaborationHint(text, () => null)
    expect(result.startsWith(`${text}\n\n`)).toBe(true)
    expect(withCollaborationHint(result, forbidden)).toBe(result)
  }
})
