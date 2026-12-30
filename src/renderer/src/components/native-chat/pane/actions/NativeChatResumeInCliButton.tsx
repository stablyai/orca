import { useContext, useMemo } from 'react'
import { SquareTerminal } from 'lucide-react'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useTranslate } from '@/i18n/use-translate'
import { AI_VAULT_AGENTS } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  runNativeChatCliFork,
  useNativeChatCliForkPending
} from '../../../tab-bar/session-actions/native-chat-cli-fork-run'
import { useChatRefusesTerminalCopy } from '../../../tab-bar/session-actions/native-chat-cli-fork-refusal'
import {
  resolveTabSessionHistorySubject,
  resolveNativeChatCliForkIdentity,
  type NativeChatCliForkIdentity,
  type NativeChatTabSession
} from '../../../tab-bar/session-actions/tab-session-history-switch'

function createExecutionHostSelector(
  tabId: string,
  worktreeId: string,
  sessionId: string,
  agent: NativeChatTabSession['agent']
) {
  let worktrees: AppState['worktreesByRepo'] | undefined
  let folders: AppState['folderWorkspaces'] | undefined
  let groups: AppState['projectGroups'] | undefined
  let repos: AppState['repos'] | undefined
  let scope: NativeChatCliForkIdentity['executionHostScope'] | null = null
  return (state: AppState) => {
    const nextWorktrees = selectWorktreesByRepo(state)
    const nextFolders = selectFolderWorkspaces(state)
    if (
      worktrees !== nextWorktrees ||
      folders !== nextFolders ||
      groups !== state.projectGroups ||
      repos !== state.repos
    ) {
      scope =
        resolveNativeChatCliForkIdentity(state, {
          tab: { id: tabId, worktreeId },
          nativeChat: { sessionId, agent }
        })?.executionHostScope ?? null
      worktrees = nextWorktrees
      folders = nextFolders
      groups = state.projectGroups
      repos = state.repos
    }
    return scope
  }
}

export function NativeChatResumeInCliButton({
  tabId,
  worktreeId,
  nativeChat
}: {
  tabId: string
  worktreeId: string
  nativeChat: NativeChatTabSession
}): React.JSX.Element | null {
  const t = useTranslate()
  const confirm = useContext(ConfirmationDialogContext)
  const tab = { id: tabId, worktreeId }
  const { sessionId, agent: nativeAgent } = nativeChat
  const bots = useBots()
  // A workspace can stop or start being a bot's home while its chat stays open.
  const isBotHome = useBotsEnabled() && findBotByWorkspace(bots, worktreeId) !== null
  const selectExecutionHost = useMemo(
    () =>
      isBotHome
        ? () => null
        : createExecutionHostSelector(tabId, worktreeId, sessionId, nativeAgent),
    [isBotHome, tabId, worktreeId, sessionId, nativeAgent]
  )
  const executionHostScope = useAppStore(selectExecutionHost)
  const refused = useChatRefusesTerminalCopy(executionHostScope, worktreeId, nativeChat.sessionId)
  const pending = useNativeChatCliForkPending(
    executionHostScope ? { executionHostScope, sessionId: nativeChat.sessionId } : null
  )
  const agent = AI_VAULT_AGENTS.find((candidate) => candidate === nativeChat.agent)
  const label = t(
    'components.tab.bar.SortableTabContextMenu.openTerminalCopy',
    'Open a copy in terminal'
  )
  if (!executionHostScope || refused || !agent) {
    return null
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="pane-title"
          size="icon-xs"
          aria-label={label}
          disabled={pending}
          aria-busy={pending || undefined}
          onClick={(event) => {
            event.stopPropagation()
            const subject = resolveTabSessionHistorySubject(useAppStore.getState(), {
              tab,
              nativeChat
            })
            if (subject?.kind === 'chat') {
              void runNativeChatCliFork({ subject, tab, agent, confirm })
            }
          }}
        >
          <SquareTerminal className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        <span className="block">{label}</span>
        <span className="block">
          {t(
            'auto.components.right.sidebar.AiVaultSessionRow.resumeInNewCliTooltipChat',
            'This chat keeps its own session and any running work.'
          )}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
