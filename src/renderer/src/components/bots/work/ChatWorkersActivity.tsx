import { useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useFocusedChatWorkers } from '@/lib/focused-chat-workers'
import { useOpensAgentAt } from '@/lib/bots/use-bot-member-limit'
import { openOrchestrationWorker } from '@/lib/open-orchestration-worker'
import { canStopOrchestrationWorker } from '@/lib/stop-orchestration-worker'
import { selectWorkerChatBeside } from '@/lib/worker-chat-beside'
import {
  closeWorkerChatPanel,
  openWorkerBesideChat,
  useOpenedWorker
} from '@/lib/worker-chat-panel'
import { toggleWorkerPin, useWorkerPins } from '@/lib/worker-pins'
import { useWorkerSearch } from '@/lib/worker-search'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  sessionWorkerIsRunning,
  sessionWorkerNeverStarted,
  type OrchestrationSessionWorker
} from '#shared/orchestration-session-workers'
import { ActivitySection } from './ActivitySection'
import { WorkerActivityRow } from './WorkerActivityRow'
import { WorkerChatPane } from './WorkerChatPane'
import { WorkerSearchField } from './WorkerSearchField'
import { CHAT_WORKER_GROUPS, chatWorkerGroupLabel, groupChatWorkers } from './chat-worker-groups'
import { useWorkerListFocus } from './use-worker-list-focus'

/** The focused chat's workers by what they need, or the one opened from the list, beside the chat. */
export function ChatWorkersActivity(): React.JSX.Element | null {
  const t = useTranslate()
  const { tab, target, workers: feed } = useFocusedChatWorkers(true)
  const { pinned, workers } = useWorkerPins(tab?.entityId, target, feed)
  const list = useRef<HTMLDivElement>(null)
  const focus = useWorkerListFocus(list)
  const opened = useOpenedWorker(tab?.entityId)
  const search = useWorkerSearch(tab?.entityId, target, workers)
  const openedWorker = opened
    ? (workers.find((worker) => worker.dispatchId === opened.dispatchId) ?? opened)
    : undefined
  const openedTab = useAppStoreFields(
    ['unifiedTabsByWorktree', 'groupsByWorktree', 'activeWorktreeId'],
    (state) => selectWorkerChatBeside(state, openedWorker)
  )
  const opensAt = useOpensAgentAt(tab?.worktreeId ?? null)
  if (!tab || workers.length === 0) {
    return null
  }
  if (openedWorker && openedTab) {
    return (
      <WorkerChatPane
        key={openedWorker.dispatchId}
        tab={openedTab}
        title={openedWorker.title}
        onBack={() => {
          focus.ask({ dispatchId: openedWorker.dispatchId, on: 'row' })
          closeWorkerChatPanel()
        }}
        onOpenTab={() => {
          closeWorkerChatPanel()
          void openOrchestrationWorker(openedWorker, target)
        }}
      />
    )
  }
  const canOpen = (worker: OrchestrationSessionWorker): boolean =>
    !sessionWorkerNeverStarted(worker) &&
    opensAt({ worktreeId: worker.worktreeId, sessionId: worker.chatSessionId })
  const chatName = tab.customLabel ?? tab.label
  const origin = t('bots.activity.startedIn', 'Started in {{name}}', { name: chatName })
  const row = (worker: OrchestrationSessionWorker): React.JSX.Element => (
    <WorkerActivityRow
      key={worker.dispatchId}
      dispatchId={worker.dispatchId}
      title={worker.title}
      dot={null}
      running={sessionWorkerIsRunning(worker)}
      origin={origin}
      coordinator={chatName}
      workspaceId={worker.worktreeId}
      worker={worker}
      canStop={canStopOrchestrationWorker(target)}
      target={target}
      pin={{
        pinned: pinned.has(worker.dispatchId),
        toggle: (byKeyboard) => {
          if (toggleWorkerPin(tab.entityId, worker.dispatchId) && byKeyboard) {
            focus.ask({ dispatchId: worker.dispatchId, on: 'pin' })
          }
        }
      }}
      onOpen={
        canOpen(worker) ? () => openWorkerBesideChat(tab.entityId, worker, target) : undefined
      }
    />
  )
  const groups = groupChatWorkers(search.shown, pinned)
  const openFirst = (): void => {
    const first = CHAT_WORKER_GROUPS.flatMap((group) => groups[group]).find(canOpen)
    if (first) {
      openWorkerBesideChat(tab.entityId, first, target)
    }
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkerSearchField
        query={search.query}
        onQueryChange={search.setQuery}
        onOpenFirst={openFirst}
      />
      <div
        ref={list}
        tabIndex={-1}
        className="scrollbar-sleek outline-none flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 py-3"
      >
        {CHAT_WORKER_GROUPS.map((group) =>
          groups[group].length > 0 ? (
            <ActivitySection
              key={group}
              title={chatWorkerGroupLabel(group, t)}
              count={groups[group].length}
            >
              {groups[group].map(row)}
            </ActivitySection>
          ) : null
        )}
        <p role="status" className="px-2 text-xs text-muted-foreground empty:hidden">
          {search.failed
            ? t('bots.activity.searchFailed', 'Could not search older workers')
            : search.shown.length === 0 && !search.pending
              ? t('bots.search.noMatches', 'No matches')
              : null}
        </p>
      </div>
    </div>
  )
}
