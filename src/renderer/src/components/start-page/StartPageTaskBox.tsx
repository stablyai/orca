import { useCallback, useMemo } from 'react'
import type { StartPageTaskBoxProps } from '@/lib/workspace/creation/start-page-composer-props'
import { LaunchPromptComposer } from '@/components/agent/AgentLaunchPromptComposer'
import { useTranslate } from '@/i18n/use-translate'
import { escapeStartPage } from './start-page-focus'
import { getNativeChatAgentProfile } from '#shared/native-chat/input/commands/native-chat-agent-profiles'

/** The page's task: Orca's own chat box, so nothing moves once the chat opens. */
export function StartPageTaskBox({
  draftScopeKey,
  agent,
  contactName,
  worktreeId,
  hostId,
  holdsFiles,
  handle,
  agentPicker,
  source,
  primary,
  onSend
}: StartPageTaskBoxProps & { draftScopeKey: string }): React.JSX.Element {
  const t = useTranslate()
  const toolbar = useMemo(
    () => ({ agent: agentPicker, source, primary, onEscape: escapeStartPage }),
    [agentPicker, primary, source]
  )
  const captureLaunch = useCallback(() => onSend, [onSend])
  return (
    <LaunchPromptComposer
      scopeKey={draftScopeKey}
      agent={agent}
      worktreeId={worktreeId}
      hostId={hostId}
      holdsFiles={holdsFiles}
      placeholder={
        contactName
          ? t('startPage.messageContact', 'Message {{name}}', { name: contactName })
          : getNativeChatAgentProfile(agent)
            ? source
              ? t(
                  'startPage.taskPlaceholderSources',
                  'Describe a task, / for skills, @ for files, # for issues'
                )
              : t('startPage.taskPlaceholder', 'Describe a task, / for skills, @ for files')
            : t('startPage.taskPlaceholderFiles', 'Describe a task, @ for files')
      }
      toolbar={toolbar}
      composerRef={handle}
      captureLaunch={captureLaunch}
    />
  )
}
