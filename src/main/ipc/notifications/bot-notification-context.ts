import type { ReadonlyAutomationRun } from '../../../shared/automations/history/automation-run'
import { chatPaneKeySessionId } from '../../../shared/agent-session/view/chat-pane-address'
import type { BotLookupIndex } from '../../../shared/bots/bot-lookup-index'
import type { Bot } from '../../../shared/bot-types'
import { isLocalExecutionHost } from '../../../shared/execution-host/execution-host'
import type { NotificationDispatchRequest } from '../../../shared/notifications/notification-settings-types'
import { physicalWorkspaceOf } from '../../../shared/workspace/identity/person-workspace-key'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../shared/worktree/host-qualified-identity'

export function botForDesktopNotification(
  args: NotificationDispatchRequest,
  resolveWorkspace: () => string | null,
  botLookup: Pick<BotLookupIndex<Bot>, 'byHome'>
): Bot | null {
  if (
    args.source !== 'agent-task-complete' ||
    args.surface !== 'agent-session' ||
    args.executionHost
  ) {
    return null
  }
  const workspaceIdentity = resolveWorkspace()
  if (
    !workspaceIdentity ||
    !isLocalExecutionHost(getExecutionHostIdFromWorktreeHostIdentity(workspaceIdentity))
  ) {
    return null
  }
  return botLookup.byHome(physicalWorkspaceOf(getWorktreeIdFromHostIdentity(workspaceIdentity)))
}

type RunLabel = Pick<ReadonlyAutomationRun, 'chatSessionId' | 'title'>

export function automationLabelForNotification(
  args: Pick<NotificationDispatchRequest, 'paneKey' | 'terminalTitle'>,
  runs: readonly RunLabel[]
): string | undefined {
  const sessionId = args.paneKey ? chatPaneKeySessionId(args.paneKey) : null
  const title = args.terminalTitle
  // Only expose a stored automation label attached to this chat, since chat titles can be generated from prose.
  if (sessionId && title && !/[/\\]/u.test(title)) {
    return runs.find((run) => run.chatSessionId === sessionId && run.title === title)?.title
  }
  return undefined
}
