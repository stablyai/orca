// @vitest-environment happy-dom
import { useCallback } from 'react'
import { act, renderHook } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { useRichMarkdownPendingAnchor } from './useRichMarkdownPendingAnchor'
import { autoFocusRichEditor } from './rich-markdown-auto-focus'
import { usePendingMarkdownAnchor } from '../../markdown/navigation/usePendingMarkdownAnchor'
import type { Tab, TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'

const scrollIntoView = vi.fn<(this: HTMLElement, arg?: boolean | ScrollIntoViewOptions) => void>()
let editor: Editor
let root: HTMLDivElement

const panes: { editor: Editor; root: HTMLDivElement }[] = []

let cancelAutoFocusRef: { current: (() => void) | null }

function createEditor(content: string): void {
  const paneRoot = document.createElement('div')
  const paneCancelAutoFocusRef: { current: (() => void) | null } = { current: null }
  root = paneRoot
  cancelAutoFocusRef = paneCancelAutoFocusRef
  document.body.append(root)
  editor = new Editor({
    element: root,
    extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
    content,
    contentType: 'markdown',
    // Same start-of-document autofocus the real editor config runs on create.
    onCreate: ({ editor: created }) => {
      paneCancelAutoFocusRef.current = autoFocusRichEditor(created, paneRoot)
    }
  })
  panes.push({ editor, root })
}

async function frames(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50)
  })
}

function mountHook(viewStateId = 'file-1'): void {
  const pane = { editor, rootRef: { current: root }, cancelAutoFocusRef }
  renderHook(() => {
    const pendingAnchor = usePendingMarkdownAnchor('file-1', viewStateId, 'wt-1')
    // Same consumption EditorMarkdownFileSurface passes as onPendingAnchorSettled.
    const onPendingAnchorSettled = useCallback(() => {
      if (pendingAnchor) {
        useAppStore.getState().consumePendingMarkdownAnchor(pendingAnchor)
      }
    }, [pendingAnchor])
    useRichMarkdownPendingAnchor({ ...pane, pendingAnchor, onPendingAnchorSettled })
  })
}

describe('useRichMarkdownPendingAnchor', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    HTMLElement.prototype.scrollIntoView = scrollIntoView
    scrollIntoView.mockClear()
  })

  afterEach(() => {
    for (const pane of panes.splice(0)) {
      pane.editor.destroy()
      pane.root.remove()
    }
    useAppStore.setState({
      pendingMarkdownAnchor: null,
      activeGroupIdByWorktree: {},
      groupsByWorktree: {},
      unifiedTabsByWorktree: {}
    })
    vi.useRealTimers()
  })

  it.each([
    ['install', 'Install'],
    // Why: link fragments reach the store URL-encoded, as URL parsing leaves them.
    ['%C3%BCber-uns', 'Über uns']
  ])('scrolls to the pending heading #%s and clears it', async (anchor, heading) => {
    createEditor(`# Intro\n\n## ${heading}\n\ntext`)
    useAppStore.setState({ pendingMarkdownAnchor: { fileId: 'file-1', anchor } })
    mountHook()
    await frames()

    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(scrollIntoView.mock.contexts[0]).toHaveProperty('textContent', heading)
    expect(useAppStore.getState().pendingMarkdownAnchor).toBeNull()
  })

  it('puts the caret on the heading instead of the start-of-document autofocus', async () => {
    createEditor('# Intro\n\ntext\n\n## Install\n\nmore')
    useAppStore.setState({ pendingMarkdownAnchor: { fileId: 'file-1', anchor: 'install' } })
    mountHook()
    await frames()

    expect(editor.state.selection.$from.parent.textContent).toBe('Install')
  })

  it('consumes an anchor with no matching heading so a later edit cannot scroll', async () => {
    createEditor('# Intro')
    useAppStore.setState({ pendingMarkdownAnchor: { fileId: 'file-1', anchor: 'install' } })
    mountHook()
    await frames()
    expect(useAppStore.getState().pendingMarkdownAnchor).toBeNull()

    await act(async () => {
      editor.commands.setContent('# Intro\n\n## Install', {
        contentType: 'markdown',
        emitUpdate: true
      })
    })
    await frames()

    expect(scrollIntoView.mock.contexts.map((element) => element.textContent)).not.toContain(
      'Install'
    )
  })

  it('scrolls only the active group view when another pane already shows the file', async () => {
    const group = (id: string, tabId: string): TabGroup => ({
      id,
      worktreeId: 'wt-1',
      activeTabId: tabId,
      tabOrder: [tabId]
    })
    const tab = (id: string, groupId: string): Tab => ({
      id,
      entityId: 'file-1',
      groupId,
      worktreeId: 'wt-1',
      contentType: 'editor',
      label: 'guide.md',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    })
    useAppStore.setState({
      activeGroupIdByWorktree: { 'wt-1': 'group-a' },
      groupsByWorktree: { 'wt-1': [group('group-a', 'tab-a'), group('group-b', 'tab-b')] },
      unifiedTabsByWorktree: { 'wt-1': [tab('tab-a', 'group-a'), tab('tab-b', 'group-b')] },
      pendingMarkdownAnchor: { fileId: 'file-1', anchor: 'install' }
    })
    createEditor('## Install')
    mountHook('tab-b')
    await frames()
    expect(scrollIntoView).not.toHaveBeenCalled()

    // Why: the newly opened view's Tiptap editor exists only after the other pane's effect ran.
    createEditor('## Install')
    const openedRoot = root
    mountHook('tab-a')
    await frames()

    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(openedRoot.contains(scrollIntoView.mock.contexts[0])).toBe(true)
    expect(useAppStore.getState().pendingMarkdownAnchor).toBeNull()
  })
})
