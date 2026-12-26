import { useMemo, type ReactNode, type Ref } from 'react'
import { LaunchPromptComposer } from '@/components/agent/AgentLaunchPromptComposer'
import { useTranslate } from '@/i18n/use-translate'
import { escapeStartPage } from './start-page-focus'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { getNativeChatAgentProfile } from '../../../../shared/native-chat/input/commands/native-chat-agent-profiles'

export type StartPageTaskBoxProps = {
  agent: TuiAgent
  /** Whose files and skills the task can name; a new workspace starts as a copy of the project's own. */
  worktreeId: string | undefined
  handle: Ref<NativeChatComposerHandle>
  agentPicker: ReactNode
  primary: ReactNode
  /** Creates with the finished text; false keeps the draft in the box. */
  onSend: (task: string) => boolean
}

/** The page's task: Orca's own chat box, so nothing moves once the chat opens. */
export function StartPageTaskBox({
  draftScopeKey,
  agent,
  worktreeId,
  handle,
  agentPicker,
  primary,
  onSend
}: StartPageTaskBoxProps & { draftScopeKey: string }): React.JSX.Element {
  const t = useTranslate()
  const toolbar = useMemo(
    () => ({ agent: agentPicker, primary, onEscape: escapeStartPage }),
    [agentPicker, primary]
  )
  return (
    <LaunchPromptComposer
      scopeKey={draftScopeKey}
      agent={agent}
      worktreeId={worktreeId}
      placeholder={
        getNativeChatAgentProfile(agent)
          ? t('startPage.taskPlaceholder', 'Describe a task, / for skills, @ for files')
          : t('startPage.taskPlaceholderFiles', 'Describe a task, @ for files')
      }
      toolbar={toolbar}
      composerRef={handle}
      captureLaunch={useCallback(() => onSend, [onSend])}
    />
  )
}
