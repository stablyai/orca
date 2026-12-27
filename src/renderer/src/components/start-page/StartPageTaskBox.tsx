import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { useMemo, type ReactNode, type Ref } from 'react'
import { LaunchPromptComposer } from '@/components/agent/AgentLaunchPromptComposer'
import { useTranslate } from '@/i18n/use-translate'
import { escapeStartPage } from './start-page-focus'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import type { NativeChatComposerDraftImage } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { getNativeChatAgentProfile } from '#shared/native-chat/input/commands/native-chat-agent-profiles'

export type StartPageTaskBoxProps = {
  agent: TuiAgent
  /** The bot or group being written to, in place of an agent. */
  contactName?: string
  /** Whose files and skills the task can name; a new workspace starts as a copy of the project's own. */
  worktreeId: string | undefined
  hostId?: ExecutionHostId | null
  /** No workspace says yet where files go, but it will be on this machine. */
  holdsFiles: boolean
  handle: Ref<NativeChatComposerHandle>
  agentPicker: ReactNode
  /** Finds an issue, PR or branch to start from; null where there is none to find. */
  source: ReactNode
  primary: ReactNode
  /** Creates with the finished text and images; false keeps the draft in the box. */
  onSend: (task: string, images: readonly NativeChatComposerDraftImage[]) => boolean
}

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
      captureLaunch={useCallback(() => onSend, [onSend])}
    />
  )
}
