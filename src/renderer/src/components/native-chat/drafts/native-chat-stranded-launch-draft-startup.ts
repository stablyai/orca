import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  hasStructuredAgentLaunchCancellationTombstonePersisted,
  readStructuredAgentLaunchRecord
} from '@/lib/agent-session/launch/structured-agent-session-launch-persistence'
import { structuredAgentSessionDraftScopeKey } from './native-chat-draft-scope'
import { resolveNativeChatDraftOwner } from './native-chat-draft-owner'
import type { NativeChatComposerDraftOwner } from './native-chat-composer-draft-storage'
import {
  configureLaunchDraftRecovery,
  recoverStrandedLaunchDrafts
} from './native-chat-launch-draft-recovery'
import {
  hasStrandedLaunchDraftOffers,
  subscribeStrandedLaunchDraftOffers,
  notifyLaunchDraftOffers
} from './native-chat-launch-draft-checkpoint'

const context = {
  hasLiveCreation: (id: string) => Boolean(useAppStore.getState().pendingWorktreeCreations[id]),
  isDestinationSessionCancelled: hasStructuredAgentLaunchCancellationTombstonePersisted,
  hasLiveDestinationSession(id: string, owner?: NativeChatComposerDraftOwner): boolean {
    const state = useAppStore.getState()
    const live = resolveNativeChatDraftOwner(state, structuredAgentSessionDraftScopeKey(id))
    if (live) {
      return (
        !owner ||
        (live.executionHostId === owner.executionHostId && live.workspaceId === owner.workspaceId)
      )
    }
    const launch = readStructuredAgentLaunchRecord(id)
    return (
      !!launch &&
      launch.lifecycle !== 'failed' &&
      !!launch.surfaceAddress &&
      (!owner ||
        (launch.executionHostId === owner.executionHostId &&
          launch.surfaceAddress.worktreeId === owner.workspaceId))
    )
  }
}

/** A paired host can publish its tabs after both draft and session hydration. */
export function watchLaunchDraftDestinations(): () => void {
  configureLaunchDraftRecovery(context)
  let stop: (() => void) | undefined
  function watch(): void {
    if (!hasStrandedLaunchDraftOffers()) {
      stop?.()
      stop = undefined
    } else if (!stop) {
      stop = subscribeAppStoreKeys(['unifiedTabsByWorktree', 'repos', 'worktreesByRepo'], () => {
        notifyLaunchDraftOffers()
        void recoverStrandedLaunchDrafts(context)
      })
    }
  }
  watch()
  const unsubscribe = subscribeStrandedLaunchDraftOffers(watch)
  return () => {
    unsubscribe()
    stop?.()
  }
}

export function recoverStrandedLaunchDraftsAtStartup(): void {
  void recoverStrandedLaunchDrafts(context)
}
