// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeStructuredChatTab, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../../drafts/native-chat-draft-reset'
import { hydrateNativeChatComposerDrafts } from '../../../drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../../../drafts/native-chat-composer-draft-storage'
import { readPointMenu, setPointMenu } from '../../../selection-quotes/add-to-chat-point-menu'
import type { NativeChatMediaNote } from '../native-chat-media-notes'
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

function annotate(initial: readonly NativeChatMediaNote[] = [], text = 'Slow down') {
  let retained = initial
  const videoTab = {
    worktreeId: 'file-owner',
    tabId: file.id,
    filePath: '/demo.mp4',
    player: document.createElement('video'),
    onDraft: (notes: readonly NativeChatMediaNote[]) => {
      retained = notes
    },
    onSave: () => {}
  }
  const viewer = renderHook(() => {
    const editor = useNativeChatNotesEditor({ notes: initial })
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
  if (text) {
    act(() => {
      viewer.result.current.editor.place({ kind: 'pin', x: 0.5, y: 0.25 }, 2)
    })
    act(() => viewer.result.current.editor.setDraftText(text))
  }
  return {
    save: () => {
      act(() => viewer.result.current.delivery.saveAndReturn())
      viewer.unmount()
      return retained
    },
    dismiss: () => {
      viewer.unmount()
      return retained
    }
  }
}

it('preserves typed input and adds only new notes across repeated saves', () => {
  const notes = annotate().save()
  const first = 'Please review\n\nNotes on /demo.mp4:\nAt 0:02:\n1. [pin at (50%, 25%)] Slow down'
  expect(readNativeChatComposerDraft(scope).text).toBe(first)
  const edited = `${first}\nKeep this too`
  updateNativeChatComposerDraft(scope, { text: edited, document: undefined }, 'immediate')
  annotate(notes, '').save()
  expect(readNativeChatComposerDraft(scope).text).toBe(edited)
  annotate(notes, 'Fade').save()
  expect(readNativeChatComposerDraft(scope).text).toBe(
    `${edited}\n\nNotes on /demo.mp4:\nAt 0:02:\n2. [pin at (50%, 25%)] Fade`
  )
})

it.each([true, false])('keeps pending text out of a replacement chat (remount %s)', (remount) => {
  const viewer = annotate()
  const retained = remount ? viewer.dismiss() : null
  const replacement = makeStructuredChatTab({ worktreeId, id: 'new', entityId: 'replacement' })
  useAppStore.setState({ unifiedTabsByWorktree: { [worktreeId]: [file, replacement] } })
  const current = retained ? annotate(retained, '') : viewer
  current.save()
  expect(readNativeChatComposerDraft(scope).text).toBe('Please review')
  expect(readNativeChatComposerDraft('agent-session:replacement').text).toBe('')
  expect(readPointMenu()?.quote).toContain('Slow down')
})
