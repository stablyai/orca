// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeStructuredChatTab, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft
} from '../../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../../drafts/native-chat-draft-reset'
import { hydrateNativeChatComposerDrafts } from '../../../drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../../../drafts/native-chat-composer-draft-storage'
import { readPointMenu, setPointMenu } from '../../../selection-quotes/add-to-chat-point-menu'
import { useNativeChatNotesEditor } from '../use-native-chat-notes-editor'
import { useNativeChatNotesDelivery } from '../use-native-chat-notes-delivery'

const worktreeId = 'video-workspace'
const file = makeUnifiedTab({ worktreeId, groupId: 'g', id: 'video', contentType: 'editor' })
const chat = makeStructuredChatTab({ worktreeId, id: 'chat', entityId: 'original' })
const scope = 'agent-session:original'
const initialTabs = useAppStore.getState().unifiedTabsByWorktree

beforeEach(async () => {
  useAppStore.setState({ unifiedTabsByWorktree: { [worktreeId]: [file, chat] } })
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  await hydrateNativeChatComposerDrafts()
  appendToNativeChatComposerDraft(scope, { text: 'Please review' })
})

afterEach(() => {
  useAppStore.setState({ unifiedTabsByWorktree: initialTabs })
  clearNativeChatComposerDraftsForTests()
  setPointMenu(null)
})

function annotate() {
  const videoTab = {
    worktreeId: 'file-owner',
    tabId: file.id,
    filePath: '/demo.mp4',
    player: document.createElement('video'),
    onDraft: () => {},
    onSave: () => {}
  }
  const viewer = renderHook(() => {
    const editor = useNativeChatNotesEditor({ notes: [] })
    const delivery = useNativeChatNotesDelivery({
      videoTab,
      editor,
      opener: { current: null },
      loaded: null,
      title: 'demo.mp4',
      onOpenChange: () => {},
      showPanel: () => {},
      onRestored: () => {}
    })
    return { editor, delivery }
  })
  act(() => {
    viewer.result.current.editor.place({ kind: 'pin', x: 0.5, y: 0.25 }, 2)
  })
  act(() => viewer.result.current.editor.setDraftText('Slow down'))
  return viewer
}

it('preserves existing input and appends an unfinished note once across repeated saves', () => {
  for (let i = 0; i < 2; i++) {
    const viewer = annotate()
    act(() => viewer.result.current.delivery.saveAndReturn())
    viewer.unmount()
    if (i === 0) {
      appendToNativeChatComposerDraft(scope, { text: 'Keep this too' })
    }
  }
  expect(readNativeChatComposerDraft(scope).text).toBe(
    'Please review\n\nNotes on /demo.mp4:\nAt 0:02:\n1. [pin at (50%, 25%)] Slow down\n\nKeep this too'
  )
})

it('keeps pending text out of both drafts when the original chat is replaced', () => {
  const viewer = annotate()
  const replacement = makeStructuredChatTab({ worktreeId, id: 'new', entityId: 'replacement' })
  useAppStore.setState({ unifiedTabsByWorktree: { [worktreeId]: [file, replacement] } })
  act(() => viewer.result.current.delivery.saveAndReturn())
  expect(readNativeChatComposerDraft(scope).text).toBe('Please review')
  expect(readNativeChatComposerDraft('agent-session:replacement').text).toBe('')
  expect(readPointMenu()?.quote).toContain('Slow down')
  viewer.unmount()
})
