import { afterEach, expect, it, vi } from 'vitest'
import {
  forgetMarkdownDropTabScope,
  markdownDropTabScope,
  setMarkdownDropTabScope
} from './markdown-drop-tab-scope'
import type { MarkdownDropReadScope } from '../../../../../../shared/document-preview/doc-preview-file-access'

const frame = vi.hoisted(() => ({ view: undefined as unknown }))
vi.mock('@/runtime/workspace-layout/frames/layout-frame-workspaces', () => ({
  layoutFrameWorkspace: () => ({ tabs: [{ id: 'tab', editorView: { view: frame.view } }] })
}))
const scope: MarkdownDropReadScope = {
  version: 1,
  workspaceId: 'source',
  workspaceRoot: '/repo',
  executionHostId: 'local',
  runtimeEnvironmentId: null,
  relativePath: 'a.md',
  canonicalRoot: '/repo',
  canonicalPath: '/repo/a.md',
  generation: 'one'
}
afterEach(() => {
  forgetMarkdownDropTabScope('tab')
  frame.view = undefined
})
it('retains the source scope when a placement frame loses its view', () => {
  setMarkdownDropTabScope('tab', scope)
  frame.view = { mode: 'markdown-preview', markdownDropReadScope: scope }
  expect(markdownDropTabScope('placement', 'tab')).toEqual(scope)
  frame.view = { mode: 'markdown-preview' }
  expect(markdownDropTabScope('placement', 'tab')).toEqual(scope)
  frame.view = undefined
  expect(markdownDropTabScope('placement', 'tab')).toEqual(scope)
})
it('retains a scope learned from a paired frame after handover', () => {
  frame.view = { mode: 'markdown-preview', markdownDropReadScope: scope }
  expect(markdownDropTabScope('placement', 'tab')).toEqual(scope)
  frame.view = undefined
  expect(markdownDropTabScope('placement', 'tab')).toEqual(scope)
})
