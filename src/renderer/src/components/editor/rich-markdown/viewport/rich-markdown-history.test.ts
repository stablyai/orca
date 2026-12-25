// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { scrollTopCache } from '../../model-lifetime/retention/editor-view-state-cache'
import { captureRichMarkdownLink, RichMarkdownHistory } from './rich-markdown-history'

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => state } }))

function tab(id: string) {
  return { id, entityId: `${id}.md`, contentType: 'editor', groupId: 'g', worktreeId: 'w' }
}

const state = {
  activeWorktreeId: 'w',
  unifiedTabsByWorktree: { w: [tab('a')] },
  openFiles: [{ id: 'a.md', filePath: '/a.md' }],
  activateTab: () => {}
}

function mount(id: string, top: number) {
  const container = document.createElement('div')
  container.scrollTop = top
  return new RichMarkdownHistory(id, document.createElement('div'), container, (value) => {
    container.scrollTop = value
  })
}

it('retains a heading across remount and hands the same trail back through a renamed tab', () => {
  const first = mount('a', 42)
  const sameView = { fileId: 'a.md', viewStateId: 'a', groupId: 'g' }
  first.recordJump()
  first.dispose()
  const second = mount('a', 125)
  expect(second.canNavigate('back')).toBe(true)
  const shown = captureRichMarkdownLink('a.md', 'a')
  second.dispose()
  state.unifiedTabsByWorktree = { w: [tab('a'), tab('b')] }
  state.openFiles.push({ id: 'b.md', filePath: '/b.md' })
  shown?.({ fileId: 'b.md', viewStateId: 'b', groupId: 'g' })
  const linked = mount('b', 300)
  state.openFiles = [
    { id: 'a.md', filePath: '/renamed.md' },
    { id: 'b.md', filePath: '/b.md' }
  ]
  expect(linked.navigate('back')).toBe(true)
  expect(scrollTopCache.get('/renamed.md::a:rich')).toBe(125)
  linked.dispose()
  const restored = mount('a', 125)
  expect(restored.navigate('back')).toBe(true)
  expect(restored.position().top).toBe(42)
  // A same-view link without a matching heading must leave Forward intact.
  captureRichMarkdownLink('a.md', 'a')?.(sameView)
  expect(restored.canNavigate('back')).toBe(false)
  expect(restored.navigate('forward')).toBe(true)
  expect(restored.position().top).toBe(125)
  expect(restored.canNavigate('forward')).toBe(true)
  state.unifiedTabsByWorktree = { w: [tab('a')] }
  expect(restored.canNavigate('forward')).toBe(false)
  expect(restored.navigate('forward')).toBe(false)
  restored.dispose()
})
