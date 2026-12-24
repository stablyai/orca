// Localized Desktop labels for passive background-wait turn activity.

import type { Translate } from '@/i18n/use-translate'
import type { AgentSessionTurnBackgroundWaitActivity } from '../../../../../../shared/agent-session/agent-session-wire'

export function backgroundWaitStatusLabel(
  wait: AgentSessionTurnBackgroundWaitActivity,
  t: Translate
): string {
  const { subagents, backgroundTasks, commandsOnly } = wait
  if (subagents > 0 && backgroundTasks > 0) {
    const first = t('components.native-chat.status.waitingOnSubagentPart', '{{count}} subagents', {
      count: subagents,
      defaultValue_one: '{{count}} subagent'
    })
    const second = commandsOnly
      ? t('components.native-chat.status.waitingOnCommandPart', '{{count}} commands', {
          count: backgroundTasks,
          defaultValue_one: '{{count}} command'
        })
      : t('components.native-chat.status.waitingOnTaskPart', '{{count}} background tasks', {
          count: backgroundTasks,
          defaultValue_one: '{{count}} background task'
        })
    return t(
      'components.native-chat.status.waitingOnCombined',
      'Waiting on {{first}} and {{second}}',
      { first, second }
    )
  }
  if (subagents > 0) {
    return t('components.native-chat.status.waitingOnSubagents', 'Waiting on {{count}} subagents', {
      count: subagents,
      defaultValue_one: 'Waiting on {{count}} subagent'
    })
  }
  if (commandsOnly) {
    return t('components.native-chat.status.waitingOnCommands', 'Waiting on {{count}} commands', {
      count: backgroundTasks,
      defaultValue_one: 'Waiting on {{count}} command'
    })
  }
  return t(
    'components.native-chat.status.waitingOnTasks',
    'Waiting on {{count}} background tasks',
    {
      count: backgroundTasks,
      defaultValue_one: 'Waiting on {{count}} background task'
    }
  )
}
