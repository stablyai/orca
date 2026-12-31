import { enterNativeChatComposerVimInsertAfterSend } from '@/store/native-chat/mounted-composers/native-chat-composer-mount'
import { useCallback, type Dispatch, type SetStateAction } from 'react'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import {
  emitNativeChatMessageSent,
  emitNativeChatPickerItemAccepted
} from '@/lib/agent-session/telemetry/native-chat-telemetry'
import {
  backendChatDelivery,
  sendNativeChatMessage,
  sendNativeChatTypedCommand,
  type NativeChatSendHandle
} from '../../session/terminal/send/native-chat-runtime-send'
import {
  nativeChatComposerTargetIsRemote,
  type NativeChatResolvedTarget
} from '../submit/native-chat-composer-target'
import { recoverUnsentSlashDraft } from '../submit/recover-unsent-slash-draft'
import type { NativeChatPickerItem } from '#shared/native-chat/input/composer/native-chat-picker-items'
import type { NativeChatSendLifecycle } from '../../session/terminal/send/use-native-chat-send-lifecycle'
import type { NativeChatPtySessionOptionsSurface } from '#shared/native-chat/input/session-options/native-chat-pty-session-options'
import {
  answerNativeChatCommandInComposer,
  type NativeChatLocalCommandAnswer
} from '../../session/options/terminal/use-native-chat-local-command-answer'

export function useNativeChatPickerCommandDispatch(args: {
  agent: AgentType
  draftScopeKey: string
  imageAttachments: readonly unknown[]
  disabled: boolean
  isDispatchingSessionOption: boolean
  resolveTarget: () => NativeChatResolvedTarget | null
  onSlashCommand?: (command: string, output?: string) => void
  onCommandSent: (command: string, delivery: NativeChatSendHandle) => void
  answerCommandLocally?: NativeChatLocalCommandAnswer
  onSubmitted?: () => void
  sessionOptionsSurface: NativeChatPtySessionOptionsSurface | null
  trackPendingSend: NativeChatSendLifecycle['trackPendingSend']
  setDraft: (value: string) => void
  setCaret: Dispatch<SetStateAction<number>>
  setActiveSuggestion: Dispatch<SetStateAction<number>>
  clearSkillOrigin: () => void
  clearImageAttachments: () => void
  setNotice: (notice: string | null) => void
}): (command: Extract<NativeChatPickerItem, { kind: 'command' }>) => void {
  const {
    agent,
    draftScopeKey,
    imageAttachments,
    disabled,
    isDispatchingSessionOption,
    resolveTarget,
    onSlashCommand,
    onCommandSent,
    answerCommandLocally,
    onSubmitted,
    sessionOptionsSurface,
    trackPendingSend,
    setDraft,
    setCaret,
    setActiveSuggestion,
    clearSkillOrigin,
    clearImageAttachments,
    setNotice
  } = args
  return useCallback(
    (command) => {
      const text = `/${command.name}`
      const target = resolveTarget()
      if (!target || disabled || isDispatchingSessionOption) {
        return
      }
      if (
        answerNativeChatCommandInComposer({
          draft: text,
          draftScopeKey,
          imageAttachments,
          answerCommandLocally,
          sessionOptionsSurface,
          onSlashCommand,
          onSubmitted,
          setDraft,
          setCaret,
          clearSkillOrigin,
          setNotice
        })
      ) {
        emitNativeChatPickerItemAccepted({ agent, itemKind: 'command' })
        setActiveSuggestion(0)
        return
      }
      let writeRefused = false
      const delivery =
        agent === 'codex'
          ? sendNativeChatTypedCommand(target.ptyId, text)
          : sendNativeChatMessage(target.ptyId, text, {
              ...backendChatDelivery(target.ptyId),
              onWriteRejected: () => {
                writeRefused = true
              }
            })
      trackPendingSend(delivery)
      emitNativeChatPickerItemAccepted({ agent, itemKind: 'command' })
      // Match typed-command composer cleanup; stale attachments must not ride the next prompt.
      onCommandSent(text, delivery)
      emitNativeChatMessageSent({
        agent,
        runtime: nativeChatComposerTargetIsRemote(target.ptyId) ? 'remote' : 'local'
      })
      onSubmitted?.()
      recoverUnsentSlashDraft(draftScopeKey, delivery, () => writeRefused)
      enterNativeChatComposerVimInsertAfterSend(draftScopeKey)
      setDraft('')
      setCaret(0)
      setActiveSuggestion(0)
      clearSkillOrigin()
      clearImageAttachments()
      setNotice(null)
    },
    [
      agent,
      draftScopeKey,
      imageAttachments,
      answerCommandLocally,
      clearImageAttachments,
      clearSkillOrigin,
      disabled,
      isDispatchingSessionOption,
      onCommandSent,
      onSlashCommand,
      onSubmitted,
      resolveTarget,
      sessionOptionsSurface,
      setActiveSuggestion,
      setCaret,
      setDraft,
      setNotice,
      trackPendingSend
    ]
  )
}
