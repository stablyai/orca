// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import {
  draftScopesWithLocalImageIn,
  records
} from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { moveNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-move'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { recheckNativeChatComposerDraftImagesIn } from './native-chat-composer-draft-image-check'

afterEach(() => {
  vi.restoreAllMocks()
  clearNativeChatComposerDraftsForTests()
  delete (window as { api?: unknown }).api
})

it('marks a deleted image after a draft move and skips unrelated drafts on sweep', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()

  const pathExists = vi.fn().mockResolvedValue(false)
  ;(window as { api?: unknown }).api = { fs: { pathExists } }

  const fromScope = 'agent-session:from'
  const toScope = 'agent-session:to'
  const sharedScope = 'agent-session:shared'
  updateNativeChatComposerDraft(
    fromScope,
    { text: 'moved', images: [{ id: 'img-moved', path: '/uploads/swept/nested/photo.png' }] },
    'immediate'
  )
  updateNativeChatComposerDraft(
    sharedScope,
    { text: 'win', images: [{ id: 'img-win', path: 'C:\\uploads\\win-dir\\sub\\pic.png' }] },
    'immediate'
  )
  for (let i = 0; i < 98; i++) {
    updateNativeChatComposerDraft(
      `agent-session:other-${i}`,
      { text: '', images: [{ id: `img-${i}`, path: `/uploads/live-${i}/photo.png` }] },
      'immediate'
    )
  }

  moveNativeChatComposerDraft(fromScope, toScope)
  expect(records.size).toBe(100)

  const recordGetSpy = vi.spyOn(records, 'get')
  recheckNativeChatComposerDraftImagesIn('/uploads/unused')
  expect(recordGetSpy).toHaveBeenCalledTimes(0)
  expect(draftScopesWithLocalImageIn('/uploads/unused')).toBeUndefined()

  recheckNativeChatComposerDraftImagesIn('/uploads/swept')
  await vi.waitFor(() => {
    expect(readNativeChatComposerDraft(toScope).images[0]?.unavailableName).toBe('photo.png')
  })
  expect(draftScopesWithLocalImageIn('/uploads/swept')).toBeUndefined()

  recheckNativeChatComposerDraftImagesIn('C:\\uploads\\win-dir')
  await vi.waitFor(() => {
    expect(readNativeChatComposerDraft(sharedScope).images[0]?.unavailableName).toBe('pic.png')
  })
})
