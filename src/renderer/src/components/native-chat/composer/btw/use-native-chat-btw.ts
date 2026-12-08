import { useCallback, useEffect, useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import {
  isNativeChatBtwCommand,
  parseNativeChatBtwDraft
} from '../../../../../../shared/native-chat/input/commands/native-chat-btw-command'
import { NATIVE_CHAT_PASTED_TEXT_TOKEN } from '../../paste/native-chat-pasted-text-reference'
import { promptHasAttachmentReferences } from '../editor/native-chat-prompt-document'
import { nativeChatPendingAttachmentSnapshot } from '../../attachments/chips/native-chat-pending-attachment-cache'
import { mayHoldAgentReferences } from '../../../../../../shared/orchestration/mailbox/orchestration-agent-reference'
import type { NativeChatPickerState } from '../pickers/use-native-chat-picker-state'
import { readNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import type { NativeChatResumeCommand } from '../pickers/use-native-chat-resume-command'

export type NativeChatBtwState = {
  question: string
  status: 'loading' | 'done' | 'error'
  answer?: string
  error?: string
  model?: string
  inFlightTools?: number
}

type EditorControls = {
  textareaRef: { current: { focus: () => void } | null }
  setDraft: (value: string) => void
  setCaret: (pos: number) => void
}

export function useNativeChatBtw({
  structuredTransport,
  draftScopeKey,
  picker,
  editor,
  setNotice
}: {
  structuredTransport: Pick<NativeChatStructuredComposerTransport, 'askBtw'> | undefined
  draftScopeKey: string
  picker: Pick<NativeChatPickerState, 'clearSkillOrigin'>
  editor: EditorControls
  setNotice?: (message: string | null) => void
}): NativeChatResumeCommand & {
  state: NativeChatBtwState | null
  dismiss: () => void
} {
  const [state, setState] = useState<NativeChatBtwState | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const requestIdRef = useRef(0)

  const askBtw = structuredTransport?.askBtw

  useEffect(
    () => () => {
      abortRef.current?.abort()
      abortRef.current = null
    },
    []
  )

  const dismiss = useCallback(() => {
    requestIdRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    setState(null)
  }, [])

  const submitQuestion = useCallback(
    (question: string) => {
      if (!askBtw) {
        return
      }
      requestIdRef.current += 1
      const id = requestIdRef.current
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      setState({ question, status: 'loading' })
      void askBtw(question, controller.signal).then(
        (result) => {
          if (requestIdRef.current !== id || controller.signal.aborted) {
            return
          }
          setState({
            question,
            status: 'done',
            answer: result.answer,
            ...(result.model ? { model: result.model } : {}),
            inFlightTools: result.inFlightTools
          })
        },
        (error: unknown) => {
          if (requestIdRef.current !== id || controller.signal.aborted) {
            return
          }
          const message =
            error instanceof Error && error.message.trim()
              ? error.message.trim()
              : translate('components.native-chat.btw.error', 'Failed to answer side question.')
          setState({ question, status: 'error', error: message })
        }
      )
    },
    [askBtw]
  )

  const matchesDraft = useCallback(
    (draft: string): boolean => askBtw !== undefined && parseNativeChatBtwDraft(draft) !== null,
    [askBtw]
  )

  const consume: NativeChatResumeCommand['consume'] = useCallback(
    (draft) => {
      if (!askBtw) {
        return false
      }
      const command = parseNativeChatBtwDraft(draft)
      if (!command) {
        return false
      }
      const storedDraft = readNativeChatComposerDraft(draftScopeKey)
      const pendingAttachments = nativeChatPendingAttachmentSnapshot(draftScopeKey)
      if (
        storedDraft.images.length > 0 ||
        pendingAttachments.length > 0 ||
        promptHasAttachmentReferences(storedDraft.document) ||
        NATIVE_CHAT_PASTED_TEXT_TOKEN.test(command.question) ||
        mayHoldAgentReferences(command.question)
      ) {
        setNotice?.(
          translate('components.native-chat.btw.textOnly', 'Side questions take plain text only.')
        )
        return true
      }

      editor.setDraft('')
      editor.setCaret(0)
      picker.clearSkillOrigin()
      setNotice?.(null)
      submitQuestion(command.question)
      return true
    },
    [askBtw, draftScopeKey, editor, picker, setNotice, submitQuestion]
  )

  const interceptPick: NativeChatResumeCommand['interceptPick'] = useCallback(
    (pick) =>
      (item): void => {
        if (
          item.kind === 'command' &&
          item.orcaOwned &&
          isNativeChatBtwCommand(item.name) &&
          (readNativeChatComposerDraft(draftScopeKey)?.text.trimStart().startsWith('/') ?? true)
        ) {
          editor.setDraft('/btw ')
          editor.setCaret(5)
          editor.textareaRef.current?.focus()
          return
        }
        pick(item)
      },
    [draftScopeKey, editor]
  )

  return { matchesDraft, consume, interceptPick, state, dismiss }
}
