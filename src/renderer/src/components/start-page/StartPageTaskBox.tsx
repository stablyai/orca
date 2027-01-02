import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import type { NativeChatComposerDraftImage } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { useCallback, useMemo } from 'react'
import type { StartPageTaskBoxProps } from '@/lib/workspace/creation/start-page-composer-props'
import { NativeChatLaunchHostContext } from '../native-chat/native-chat-room-context'
import { LaunchPromptComposer } from '@/components/agent/launch-prompt/AgentLaunchPromptComposer'
import { useTranslate } from '@/i18n/use-translate'
import { closeStartPage } from './start-page-focus'
import { getNativeChatAgentProfile } from '#shared/native-chat/input/commands/native-chat-agent-profiles'

/** The page's task: Orca's own chat box, so nothing moves once the chat opens. */
export function StartPageTaskBox({
  disabled,
  draftScopeKey,
  agent,
  contactName,
  worktreeId,
  skillHostId,
  skillRepoId,
  hostId,
  holdsFiles,
  handle,
  agentPicker,
  stepEffortRef,
  attach,
  findsSources,
  linkedSource,
  onUnlinkSource,
  onCaret,
  primary,
  onUploadingChange,
  onUploadFailed,
  onSend
}: StartPageTaskBoxProps & { draftScopeKey: string }): React.JSX.Element {
  const t = useTranslate()
  const toolbar = useMemo(
    () => ({
      agent: agentPicker,
      stepEffortRef,
      attach,
      linkedSource,
      onUnlinkSource,
      onCaret,
      primary,
      onEscape: closeStartPage
    }),
    [agentPicker, stepEffortRef, attach, linkedSource, onCaret, onUnlinkSource, primary]
  )
  const captureLaunch = useCallback(() => {
    const submitted = readNativeChatComposerDraft(draftScopeKey)
    return (text: string, images: readonly NativeChatComposerDraftImage[]) =>
      onSend(text, images, submitted)
  }, [draftScopeKey, onSend])
  return (
    <NativeChatLaunchHostContext.Provider value={hostId ?? null}>
      <LaunchPromptComposer
        disabled={disabled}
        scopeKey={draftScopeKey}
        agent={agent}
        worktreeId={worktreeId}
        skillHostId={skillHostId}
        skillRepoId={skillRepoId}
        hostId={hostId}
        holdsFiles={holdsFiles}
        placeholder={
          contactName
            ? t('startPage.messageContact', 'Message {{name}}', { name: contactName })
            : getNativeChatAgentProfile(agent)
              ? findsSources
                ? t(
                    'startPage.taskPlaceholderSources',
                    'Describe a task, / for skills, @ for files, # for issues'
                  )
                : t('startPage.taskPlaceholder', 'Describe a task, / for skills, @ for files')
              : t('startPage.taskPlaceholderFiles', 'Describe a task, @ for files')
        }
        toolbar={toolbar}
        composerRef={handle}
        onUploadingChange={onUploadingChange}
        onUploadFailed={onUploadFailed}
        captureLaunch={captureLaunch}
      />
    </NativeChatLaunchHostContext.Provider>
  )
}
