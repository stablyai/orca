import { resetLaunchDraftRecoveryForTests } from './native-chat-launch-draft-recovery'
import { ephemeralDrafts, clearDraftMemoryForTests } from './native-chat-composer-draft-memory'
import { resetNativeChatComposerDraftPersistenceForTests } from './native-chat-composer-draft-persistence'
import { resetNativeChatComposerDraftLoadForTests } from './native-chat-composer-draft-load'
import { setNativeChatComposerDraftStorageForTests } from './native-chat-composer-draft-storage'

export function clearNativeChatComposerDraftsForTests(): void {
  resetLaunchDraftRecoveryForTests()
  ephemeralDrafts.clear()
  clearDraftMemoryForTests()
  resetNativeChatComposerDraftPersistenceForTests()
  resetNativeChatComposerDraftLoadForTests()
  setNativeChatComposerDraftStorageForTests(null)
}
