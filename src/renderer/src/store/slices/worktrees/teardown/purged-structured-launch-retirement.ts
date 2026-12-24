import { markStructuredAgentSessionLaunchCancelledSilently } from '@/lib/agent-session/launch/structured-agent-session-launch-cancel'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../../types'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { chatTabsShowingConversation } from '@/components/native-chat/session/status/structured-agent-session-tabs'
import { releaseRecordedStructuredAgentSessionSends } from '@/components/native-chat/session/structured/delivery/structured-agent-session-pending-sends'
import { disposeOrchestrationSessionWorkers } from '@/lib/orchestration-session-workers'
import { forgetStructuredSessionSelection } from '@/lib/agent-session/options/structured-agent-session-selection-controller'
import { settleAgentLaunchPaneStart } from '@/lib/agent-session/launch/pane/agent-launch-pane-start'
import {
  getStructuredAgentSessionLaunchOwner,
  shouldRetainStructuredAgentSessionLaunchTab
} from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import { structuredLaunchStates } from '@/lib/agent-session/launch/structured-agent-session-launch-state-store'
import { discardStructuredAgentSessionChatSends } from '@/lib/agent-session/launch/structured-agent-session-staged-prompt'
import { forgetUnlistedCreatedChat } from '@/lib/agent-session/launch/pane/structured-agent-session-unlisted-created-chats'
import { readStructuredAgentLaunchRecords } from '@/lib/agent-session/launch/structured-agent-session-launch-persistence'
import { retireStructuredAgentSessionReadOwner } from '@/components/native-chat/session/structured/read/structured-agent-session-read-owner-registry'
import { clearWebSessionFocusIntentIfMatches } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import {
  structuredAgentSessionFocusOwner,
  structuredAgentSessionTargetForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'

/** Settles launch waits and retires chat ownership for purged tabs of one workspace. */
export function retirePurgedTabLaunches(
  s: AppState,
  worktreeId: string,
  terminalTabs: readonly TerminalTab[],
  unifiedTabs: readonly Tab[],
  cancelledSessionIds: ReadonlySet<string>
): void {
  // A launch tab that never spawned has no spawn left to answer its prompt's wait.
  for (const tab of terminalTabs) {
    if (tab.agentLaunchPane) {
      settleAgentLaunchPaneStart(tab.id, tab.agentLaunchPane.leafId, null)
    }
  }
  for (const tab of unifiedTabs) {
    if (tab.contentType === 'agent-session') {
      forgetUnlistedCreatedChat(worktreeId, tab.entityId)
      retireStructuredAgentSessionReadOwner(
        tab.entityId,
        structuredAgentSessionTargetForHost(tab.executionHostId),
        tab.executionHostId ?? ''
      )
      const target = structuredAgentSessionTargetForTab(s, tab)
      if (target) {
        forgetStructuredSessionSelection(tab.entityId, target)
        retireStructuredAgentSessionReadOwner(tab.entityId, target)
        disposeOrchestrationSessionWorkers(target, tab.entityId)
      }
    }
    // A retained launch here survived a reload, so its persisted record names its host.
    const owner =
      tab.contentType === 'agent-session' && !cancelledSessionIds.has(tab.entityId)
        ? getStructuredAgentSessionLaunchOwner(tab.entityId)
        : undefined
    const target = structuredAgentSessionTargetForHost(owner)
    if (owner && target && shouldRetainStructuredAgentSessionLaunchTab(worktreeId, tab.entityId)) {
      markStructuredAgentSessionLaunchCancelledSilently(worktreeId, tab.entityId, owner)
      discardStructuredAgentSessionChatSends(tab.entityId)
      clearWebSessionFocusIntentIfMatches(
        structuredAgentSessionFocusOwner(target),
        worktreeId,
        `agent-session:${tab.entityId}`
      )
    }
  }
}

/** Cancels provisional structured-chat launches in these worktrees, on the given host only. */
export function cancelStructuredLaunchesForWorktrees(
  worktreeIdSet: ReadonlySet<string>,
  ownedByHost?: (worktreeId: string, executionHostId: ExecutionHostId) => boolean
): Set<string> {
  const cancelledSessionIds = new Set<string>()
  for (const launch of structuredLaunchStates()) {
    const worktreeId = launch.intent.worktreeId
    if (
      worktreeIdSet.has(worktreeId) &&
      (!ownedByHost || ownedByHost(worktreeId, launch.intent.executionHostId)) &&
      shouldRetainStructuredAgentSessionLaunchTab(worktreeId, launch.intent.sessionId)
    ) {
      markStructuredAgentSessionLaunchCancelledSilently(
        worktreeId,
        launch.intent.sessionId,
        launch.intent.executionHostId
      )
      discardStructuredAgentSessionChatSends(launch.intent.sessionId)
      retireStructuredAgentSessionReadOwner(launch.intent.sessionId, launch.intent.target)
      clearWebSessionFocusIntentIfMatches(
        structuredAgentSessionFocusOwner(launch.intent.target),
        worktreeId,
        `agent-session:${launch.intent.sessionId}`
      )
      cancelledSessionIds.add(launch.intent.sessionId)
    }
  }
  // A resume that publishes on commit has no tab or in-memory launch yet; its saved record names
  // the workspace it will open in.
  for (const record of readStructuredAgentLaunchRecords()) {
    const worktreeId = record.surfaceAddress?.worktreeId
    if (
      record.executionHostId === 'local' &&
      worktreeId &&
      worktreeIdSet.has(worktreeId) &&
      (!ownedByHost || ownedByHost(worktreeId, record.executionHostId)) &&
      !cancelledSessionIds.has(record.sessionId)
    ) {
      markStructuredAgentSessionLaunchCancelledSilently(
        worktreeId,
        record.sessionId,
        record.executionHostId
      )
      discardStructuredAgentSessionChatSends(record.sessionId)
      cancelledSessionIds.add(record.sessionId)
    }
  }
  return cancelledSessionIds
}

/** Releases purged chats' recorded send echoes once the purge's resulting tabs show the chat nowhere. Echoes are
 *  keyed by session alone, so a tab left on another workspace or host still draws them. */
export function releasePurgedChatSendEchoes(
  before: Readonly<Record<string, readonly Tab[]>>,
  after: Readonly<Record<string, Tab[]>> | undefined,
  worktreeIds: Iterable<string>
): void {
  if (!after) {
    return
  }
  for (const worktreeId of worktreeIds) {
    const kept = new Set((after[worktreeId] ?? []).map((tab) => tab.id))
    for (const tab of before[worktreeId] ?? []) {
      if (
        tab.contentType === 'agent-session' &&
        !kept.has(tab.id) &&
        chatTabsShowingConversation(after, chatPaneKey(tab.entityId))[Symbol.iterator]().next().done
      ) {
        releaseRecordedStructuredAgentSessionSends(tab.entityId)
      }
    }
  }
}
