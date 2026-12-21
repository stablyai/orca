import { test, expect, vi } from 'vitest'
import { observe, registerScope, workContext, ensureWork } from './observe'
import { readBook, selectItem } from './memory'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'

function msg(id: number, text: string, role: 'user' | 'assistant' = 'user'): NativeChatMessage {
  return {
    id: String(id),
    timestamp: id,
    role,
    blocks: [{ type: 'text', text }],
    source: 'transcript'
  }
}

test('follow discussion, project and topic switches with no drafts, approvals or duplicate memories', () => {
  const d = readBook(null)
  const turns = [
    msg(1, 'OY 研发，我们先聊聊，必须保持兼容'),
    msg(2, '本地测试已通过', 'assistant'),
    msg(3, '我们聊聊 OY 商业化定价'),
    msg(4, '开始推进 Persistant')
  ]
  observe(d, 'a', '', turns, [], false)
  expect(d.items.map((w) => [w.project, w.goal, w.observed?.stage])).toEqual([
    ['OpenYards', '研发', '讨论'],
    ['OpenYards', '商业化', '讨论'],
    ['Persistant', '项目推进', '已提出执行请求']
  ])
  expect(d.items[0]?.observed?.progress).toBe('本地测试已通过')
  expect(d.sessions[0]?.current).toBe(d.items[2]?.id)
  expect(d.notes).toHaveLength(1)
  const before = JSON.stringify(d)
  observe(d, 'a', '', turns, [], false)
  expect(JSON.stringify(d)).toBe(before)
  observe(d, 'b', '', [msg(5, '再聊聊 OY 研发')], [], false)
  expect(d.sessions[1]?.current).toBe(d.items[0]?.id)
  expect(d.items[0]?.observed?.progress).toBe('本地测试已通过')
})
test('ignore agent, sensitive, ambiguous and unscoped messages', () => {
  const d = readBook(null)
  observe(
    d,
    'a',
    '',
    [
      msg(1, 'OY 与 Persistant'),
      msg(2, 'OY 密码必须记住'),
      msg(3, '开始吧'),
      { ...msg(4, 'OY 商业化'), agentId: 'child' }
    ],
    [],
    false
  )
  expect(d.items).toHaveLength(0)
})
test('respect manual selection across migration and user edits', () => {
  const d = readBook(null)
  const w = ensureWork(d, 'Mercury', 'beta')
  w.id = 'manual'
  w.stage = 'custom'
  selectItem(d, 'a', 'manual')
  observe(d, 'a', '', [msg(1, 'OY 商业化')], [], false)
  expect(d.sessions[0]?.current).toBe('manual')
  observe(d, 'a', '', [msg(1, 'OY 商业化'), msg(2, '我们接下来必须保持风格一致')], [], false)
  expect(w.stage).toBe('custom')
  expect(d.notes).toHaveLength(1)
})
test('outbound labels are canonical and scope-bound', () => {
  const d = readBook(null)
  ensureWork(d, 'OpenYards', '商业化')
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(d) })
  const detach = registerScope('a', 'one')
  try {
    expect(workContext('a', 'OY 商业化')).toBe('OpenYards · 商业化')
    d.paused = true
    expect(workContext('a', 'OY 商业化')).toBe(false)
    d.paused = false
    const second = registerScope('a', 'two')
    expect(workContext('a', 'OY 商业化')).toBe(false)
    second()
  } finally {
    detach()
    vi.unstubAllGlobals()
  }
})
