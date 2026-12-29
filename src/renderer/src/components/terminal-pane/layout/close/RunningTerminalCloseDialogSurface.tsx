import { TerminalSquare, MessageSquare } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreEntry, useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  useRunningTerminalCloseConfirmStore,
  type RunningTerminalCloseConfirmRequest
} from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import CloseTerminalDialog from './CloseTerminalDialog'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { resolveTerminalDisplayLabel } from '../../../../../../shared/workspace-layout/tab-groups/terminal-display-label'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { appStoreActions } from '@/store/actions'
import { useLiveTabLabel } from '@/store/keyed-subscriptions/use-keyed-store-hooks'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'

function CloseTarget({
  request,
  workspaceInTitle
}: {
  request: RunningTerminalCloseConfirmRequest
  workspaceInTitle: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { worktreeId, chat } = request
  const terminalWorkspace = chat ? null : (worktreeId ?? null)
  const tabs = useAppStoreEntry('unifiedTabsByWorktree', terminalWorkspace)
  const worktreeTerminalTabs = useAppStoreEntry('tabsByWorktree', terminalWorkspace)
  const generatedTitlesEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.tabAutoGenerateTitle === true
  )
  const tab = tabs?.find(
    (tab) => tab.contentType === 'terminal' && tab.entityId === request.terminalTabId
  )
  const liveLabel = useLiveTabLabel(tab?.id, tab?.label ?? '')
  const tabLabel = tab
    ? resolveTerminalDisplayLabel({
        tab: { ...tab, label: liveLabel },
        worktreeTerminalTabs,
        generatedTitlesEnabled
      })
    : chat?.label
  const workspace = useWorktreeById(worktreeId ?? null, chat?.owner ?? tab?.executionHostId)
  const isChat = request.copyKind === 'chat-agent'
  const Icon = isChat ? MessageSquare : TerminalSquare
  return (
    <div className="flex items-start gap-2 py-1 text-sm">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 [overflow-wrap:anywhere]">
        <span className="min-w-0 font-medium">
          {tabLabel ||
            (isChat
              ? t('terminal.close.chat', 'Chat')
              : t('components.tabGroup.splitPaneLanding.terminal', 'Terminal'))}
        </span>
        {workspace && !workspaceInTitle ? (
          <span className="min-w-0 text-xs text-muted-foreground">
            {resolveWorktreeDisplayName(workspace)}
          </span>
        ) : null}
      </div>
    </div>
  )
}

export default function RunningTerminalCloseDialogSurface(): React.JSX.Element {
  const request = useRunningTerminalCloseConfirmStore((state) => state.runningTerminalCloseConfirm)
  const queue = useRunningTerminalCloseConfirmStore((state) => state.queuedRequests)
  const confirmClose = useRunningTerminalCloseConfirmStore(
    (state) => state.confirmRunningTerminalClose
  )
  const confirmAllCloses = useRunningTerminalCloseConfirmStore(
    (state) => state.confirmAllRunningTerminalCloses
  )
  const dismissClose = useRunningTerminalCloseConfirmStore(
    (state) => state.dismissRunningTerminalClose
  )
  const updateSettings = appStoreActions.updateSettings
  // Process probes can overlap the synchronous pinned queue; wait instead of stacking modal focus traps.
  const pinnedRequest = useAppStoreKey('pinnedTabCloseConfirm')
  const workspace = useWorktreeById(request?.worktreeId ?? null, request?.chat?.owner ?? undefined)
  const front = useAppStoreFieldsWhen(
    request !== null,
    [
      'activeView',
      'activeWorkspaceKey',
      'activeWorktreeId',
      'activeGroupIdByWorktree',
      'groupsByWorktree',
      'unifiedTabsByWorktree'
    ],
    selectFrontTab,
    null
  )
  const targetInFront = request?.chat
    ? front?.id === request.chat.tabId
    : front?.contentType === 'terminal' && front.entityId === request?.terminalTabId
  const pendingTabs = !request
    ? []
    : request.copyKind === 'worker'
      ? [request]
      : [request, ...queue.filter((entry) => entry.copyKind !== 'worker')]
  return (
    <CloseTerminalDialog
      open={request !== null && pinnedRequest === null}
      copyKind={request?.copyKind ?? 'command'}
      // Pass the queued subject so checkbox reset runs even while the dialog stays open.
      {...(request ? { subjectKey: String(request.requestId) } : {})}
      workspaceName={workspace ? resolveWorktreeDisplayName(workspace) : undefined}
      agentName={formatAgentTypeLabel(request?.agent, '')}
      pendingTabs={pendingTabs.map((target) => (
        <CloseTarget
          key={target.requestId}
          request={target}
          workspaceInTitle={pendingTabs.length === 1 && target.copyKind === 'agent'}
        />
      ))}
      targetInFront={targetInFront}
      onCancel={dismissClose}
      onConfirm={(dontAskAgain) => {
        if (dontAskAgain) {
          void updateSettings({ skipCloseTerminalWithRunningProcessConfirm: true })
          // Why: the user just opted out of this prompt; a queued one must not still appear.
          confirmAllCloses()
          return
        }
        confirmClose()
      }}
    />
  )
}
