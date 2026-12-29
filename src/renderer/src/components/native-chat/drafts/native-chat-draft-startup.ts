import { resumeOpenChatTimers } from './resume-open-chat-timers'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { retryReadyLaunchDrafts } from '@/store/native-chat/drafts/native-chat-launch-draft-recovery'
import { useAppStore } from '../../../store/index'
import { resolveNativeChatDraftOwner } from '@/store/native-chat/drafts/native-chat-draft-owner'
import {
  hydrateNativeChatComposerDrafts,
  waitForNativeChatComposerDrafts
} from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { setNativeChatComposerDraftOwnerResolver } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { recheckNativeChatComposerDraftImagesIn } from '@/components/native-chat/drafts/native-chat-composer-draft-image-check'

// Bound startup waiting; a late load still fills drafts the user has not edited.
const DRAFT_LOAD_WAIT_MS = 1_500

/** Before any startup step, so a step that fails can't leave the drafts unloaded. */
export function startNativeChatDraftLoad(): (() => void) | undefined {
  setNativeChatComposerDraftOwnerResolver((scopeKey) =>
    resolveNativeChatDraftOwner(useAppStore.getState(), scopeKey)
  )
  // Before the load: a removal after a draft's restore check must reach it.
  const stopRechecks = window.api?.ui?.onAgentSessionUploadRemoved?.(
    recheckNativeChatComposerDraftImagesIn
  )
  const stopRecovery = subscribeAppStoreKeys(
    ['unifiedTabsByWorktree', 'worktreesByRepo', 'repos'],
    retryReadyLaunchDrafts
  )
  const stopTimers = resumeOpenChatTimers()
  void hydrateNativeChatComposerDrafts()
  return () => {
    stopTimers()
    stopRecovery()
    stopRechecks?.()
  }
}

/** Overlap draft loading with the session read so composers show drafts on their first frame. */
export function waitForNativeChatDraftsAtStartup(): Promise<void> {
  return waitForNativeChatComposerDrafts(DRAFT_LOAD_WAIT_MS)
}
