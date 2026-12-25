import { useCallback, type Dispatch, type SetStateAction } from 'react'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  emitNativeChatMessageSent,
  emitNativeChatPickerItemAccepted
} from '@/components/native-chat/telemetry/native-chat-telemetry'
import {
  sendNativeChatMessage,
  sendNativeChatTypedCommand,
  type NativeChatSendHandle
} from '../../session/terminal/send/native-chat-runtime-send'
import {
  nativeChatComposerTargetIsRemote,
  type NativeChatResolvedTarget
} from '../submit/native-chat-composer-target'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import type { NativeChatSendLifecycle } from '../../session/terminal/send/use-native-chat-send-lifecycle'
import type { NativeChatPtySessionOptionsSurface } from '../../../../../../shared/native-chat/input/session-options/native-chat-pty-session-options'
import {
  answerNativeChatCommandInComposer,
  type NativeChatLocalCommandAnswer
} from '../../session/options/terminal/use-native-chat-local-command-answer'
import { readNativeChatInputLine } from '../../session/terminal/send/native-chat-paste-landed'
import { translate } from '@/i18n/i18n'

export function useNativeChatPickerCommandDispatch(args: {
  agent: AgentType
  disabled: boolean
  isDispatchingSessionOption: boolean
  resolveTarget: () => NativeChatResolvedTarget | null
  /** The user's text on the agent's input line: '' when empty, null when unreadable. */
  readTerminalDraft?: () => string | null
  onSlashCommand?: (command: string, output?: string) => void
  onCommandSent?: (command: string, delivery: NativeChatSendHandle) => void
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
}): (
  command: Extract<NativeChatPickerItem, { kind: 'command' }>,
  /** Mouse-triggered (Clear/Compact buttons): refuse unless the terminal line is proven empty, at dispatch and again in the queued writer. Keyboard picks keep their existing route. */
  options?: { preserveTerminalInput?: boolean }
) => void {
  const {
    agent,
    disabled,
    isDispatchingSessionOption,
    resolveTarget,
    readTerminalDraft,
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
    (command, dispatchOptions) => {
      const text = `/${command.name}`
      const target = resolveTarget()
      if (!target || disabled || isDispatchingSessionOption) {
        return
      }
      if (
        answerNativeChatCommandInComposer({
          draft: text,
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
      const preserveTerminalInput = dispatchOptions?.preserveTerminalInput === true
      const noticeUnsentTerminalInput = (): void => {
        setNotice(
          translate(
            'components.native-chat.composer.terminalInputUnsent',
            'The terminal has unsent input. Send or clear it first.'
          )
        )
      }
      // The writers clear or type over the line; never spend unsent terminal text on them. Mouse actions must also prove the line empty (unreadable refuses); keyboard Codex keeps the readable-text guard.
      const refuseUnsentTerminalInput = preserveTerminalInput
        ? readNativeChatInputLine(readTerminalDraft) !== ''
        : agent === 'codex' && !!readNativeChatInputLine(readTerminalDraft)
      if (refuseUnsentTerminalInput) {
        noticeUnsentTerminalInput()
        return
      }
      const preserveOptions = preserveTerminalInput
        ? {
            clearInput: '',
            readInputLine: readTerminalDraft,
            requireEmptyInputLine: true
          }
        : undefined
      const delivery =
        agent === 'codex'
          ? preserveOptions
            ? sendNativeChatTypedCommand(target.ptyId, text, preserveOptions)
            : sendNativeChatTypedCommand(target.ptyId, text)
          : preserveOptions
            ? sendNativeChatMessage(target.ptyId, text, preserveOptions)
            : sendNativeChatMessage(target.ptyId, text)
      trackPendingSend(delivery)
      emitNativeChatPickerItemAccepted({ agent, itemKind: 'command' })
      // Match typed-command composer cleanup; stale attachments must not ride the next prompt.
      const recordCommandMarker = (): void => {
        onSlashCommand?.(text)
        onCommandSent?.(text, delivery)
      }
      if (preserveTerminalInput) {
        // The queued writer may still refuse if the terminal line gained text after dispatch; a marker recorded now would outlive a command the agent never received, and the refusal must not drop silently.
        void delivery.outcome?.then((outcome) => {
          if (outcome === 'submitted') {
            recordCommandMarker()
          } else if (outcome === 'not-submitted') {
            noticeUnsentTerminalInput()
          }
        })
      } else {
        recordCommandMarker()
      }
      sessionOptionsSurface?.recordOutgoingCommand(text)
      emitNativeChatMessageSent({
        agent,
        runtime: nativeChatComposerTargetIsRemote(target.ptyId) ? 'remote' : 'local'
      })
      onSubmitted?.()
      setDraft('')
      setCaret(0)
      setActiveSuggestion(0)
      clearSkillOrigin()
      clearImageAttachments()
      setNotice(null)
    },
    [
      agent,
      answerCommandLocally,
      clearImageAttachments,
      clearSkillOrigin,
      disabled,
      isDispatchingSessionOption,
      onCommandSent,
      onSlashCommand,
      onSubmitted,
      resolveTarget,
      readTerminalDraft,
      sessionOptionsSurface,
      setActiveSuggestion,
      setCaret,
      setDraft,
      setNotice,
      trackPendingSend
    ]
  )
}
