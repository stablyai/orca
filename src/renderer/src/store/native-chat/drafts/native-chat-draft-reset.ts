import {
  ephemeralDrafts,
  clearDraftMemoryForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { resetNativeChatComposerDraftPersistenceForTests } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import { resetNativeChatComposerDraftLoadForTests } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { setNativeChatComposerDraftStorageForTests } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'

export function clearNativeChatComposerDraftsForTests(): void {
  ephemeralDrafts.clear()
  clearDraftMemoryForTests()
  resetNativeChatComposerDraftPersistenceForTests()
  resetNativeChatComposerDraftLoadForTests()
  setNativeChatComposerDraftStorageForTests(null)
}
