import { AGENT_CLI_PRODUCT_NAMES } from '../../../shared/agent-launch/installation/agent-cli-product-names'
import type { AgentPopup } from '../../../shared/notifications/agent-popup'
import type { NotificationDispatchRequest } from '../../../shared/notifications/notification-settings-types'
import type { NotificationTranslator } from './agent-failure-notification-body'
import {
  agentNotificationDetails,
  type buildNotificationOptions,
  normalizeNotificationText
} from './notification-options'

export function buildAgentPopup(
  args: NotificationDispatchRequest,
  options: ReturnType<typeof buildNotificationOptions>,
  translate: NotificationTranslator
): Omit<AgentPopup, 'id'> {
  const common = {
    appLabel: translate('statusBar.attention.orca', 'Orca'),
    closeLabel: translate('agentCliUpdate.toastClose', 'Close'),
    body: normalizeNotificationText(options.body)
  }
  if (args.source === 'test') {
    return { ...common, title: options.title, state: 'other' }
  }

  const { agentType, agentLabel, worktreeContext, statusText } = agentNotificationDetails(
    args,
    translate
  )
  const product = agentType === 'claude' ? AGENT_CLI_PRODUCT_NAMES.claude : agentLabel
  const terminal = normalizeNotificationText(args.terminalTitle, 80)
  // 일부 터미널 훅은 작업명 대신 에이전트 식별자만 보낸다.
  const isAgentName = terminal === agentType || terminal === agentLabel || terminal === product
  const title =
    (!isAgentName && terminal) ||
    normalizeNotificationText(args.worktreeLabel || args.repoLabel, 80) ||
    product
  const needsInput = args.agentState === 'blocked' || args.agentState === 'waiting'
  const failed = args.agentTurnOutcome === 'failure' || args.agentTurnOutcome === 'interruption'
  const completed =
    args.agentState === 'done' && (!args.agentTurnOutcome || args.agentTurnOutcome === 'success')
  const hasWorkspace = args.worktreeLabel || args.repoLabel
  return {
    ...common,
    title,
    agentType,
    agentLabel: agentType && product !== title ? product : undefined,
    workspace: hasWorkspace && worktreeContext !== title ? worktreeContext : undefined,
    state: needsInput ? 'input' : failed ? 'failed' : completed ? 'complete' : 'other',
    status: completed ? translate('settings.bots.notifyTaskComplete', 'Task complete') : statusText
  }
}
