// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { nativeChatComposerDraftWritesSettled } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import { writeNativeChatDraftDocument } from '@/store/native-chat/drafts/native-chat-draft-views'
import { promptTextContent } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { useNativeChatDraft } from './use-native-chat-draft'

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
})

it('keeps an independent return when composition produces the same text or is canceled', async () => {
  const scope = 'agent-session:return'
  const storage = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  const { result } = renderHook(() => useNativeChatDraft(scope, () => true))
  act(() => {
    appendToNativeChatComposerDraft(scope, { text: '朝' }, undefined, undefined, true)
    result.current.setDraft('朝', { fromEditor: true })
  })
  expect(readNativeChatComposerDraft(scope).text).toBe('朝\n\n朝')
  act(() => {
    writeNativeChatDraftDocument(scope, '', promptTextContent(''))
    result.current.setDraft('', { fromEditor: true })
    result.current.flushDraftAppends()
  })
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.get(scope)?.text).toBe('朝')
})
