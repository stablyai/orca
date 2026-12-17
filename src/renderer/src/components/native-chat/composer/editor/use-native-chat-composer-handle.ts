import { useCallback, useImperativeHandle, type ForwardedRef } from 'react'
import type { ClipboardEventLike } from '../../paste/native-chat-clipboard-payload'
import type { NativeChatComposerHandle } from '../native-chat-composer-types'
import { useNativeChatComposerPaste } from '../../paste/use-native-chat-composer-paste'
import { useNativeChatGeneratedImageAttach } from '../../paste/use-native-chat-generated-image-attach'
import type { UseNativeChatComposerPasteArgs } from '../../paste/native-chat-composer-paste-options'
import { useNativeChatTypedInsertion } from './use-native-chat-typed-insertion'
import { useNativeChatPastedTextFile } from '../../paste/use-native-chat-pasted-text-file'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { glowNativeChatComposer } from '../../native-chat-composer-glow'
import { stripNativeChatAddedText } from '../controls/native-chat-hidden-characters'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import {
  MAX_NATIVE_CHAT_CITATIONS,
  type NativeChatCitation
} from '../../../../../../shared/native-chat/input/quotes/native-chat-citation'

type UseNativeChatComposerHandleArgs = Parameters<typeof useNativeChatTypedInsertion>[0] &
  Omit<UseNativeChatComposerPasteArgs, 'insertTypedText'> & {
    /** Intake only: captured with the paste action, never consulted during settlement. */
    resend?: NativeChatComposerHandle['resend']
    /** A structured chat's editor while it shows this scope, where a long paste saved as a file lands. */
    pastedTextEditor: (() => NativeChatComposerInput | null) | null
    /** Text this long pastes as a "Pasted text" file; defaults to chat's. */
    longPasteThreshold?: number
  }

/** Record where a quote just appended to the draft came from; past the limit a quote stays plain.
 *  `held` are the citations the draft had before its text changed: writing the text keeps only the
 *  quotes it still carries, which drops one whose words the new quote repeats. */
function addDraftCitation(
  scopeKey: string,
  citation: NativeChatCitation,
  held: readonly NativeChatCitation[] | undefined
): void {
  if ((held?.length ?? 0) >= MAX_NATIVE_CHAT_CITATIONS) {
    return
  }
  updateNativeChatComposerDraft(scopeKey, { citations: [...(held ?? []), citation] }, 'immediate')
}

/** Expose typed/pasted insertion to pane routing and return the paste handler. */
export function useNativeChatComposerHandle(
  ref: ForwardedRef<NativeChatComposerHandle>,
  args: UseNativeChatComposerHandleArgs
): (event: ClipboardEventLike) => void {
  const { textareaRef, isComposing, setDraft, setActiveSuggestion, ...pasteArgs } = args
  const {
    insertTypedText,
    appendText: appendPlainText,
    acceptsText,
    insertPastedText,
    focus: focusInput,
    contains
  } = useNativeChatTypedInsertion({
    textareaRef,
    isComposing,
    setDraft,
    setCaret: args.setCaret,
    setActiveSuggestion
  })

  const { attachmentScopeKey } = args
  const appendText = useCallback(
    (text: string, options?: { glow?: boolean }): void => {
      appendPlainText(stripNativeChatAddedText(attachmentScopeKey, text))
      if (options?.glow && attachmentScopeKey) {
        glowNativeChatComposer(attachmentScopeKey)
      }
    },
    [appendPlainText, attachmentScopeKey]
  )
  const appendQuote = useCallback(
    (text: string, citation: NativeChatCitation | null): void => {
      const held = attachmentScopeKey
        ? readNativeChatComposerDraft(attachmentScopeKey).citations
        : undefined
      appendPlainText(stripNativeChatAddedText(attachmentScopeKey, text))
      if (citation && attachmentScopeKey && acceptsText()) {
        addDraftCitation(attachmentScopeKey, citation, held)
      }
    },
    [acceptsText, appendPlainText, attachmentScopeKey]
  )

  const focus = useCallback(
    (options?: { caretAtEnd?: boolean; glow?: boolean }): boolean => {
      const focused = focusInput(options)
      if (focused && options?.glow && attachmentScopeKey) {
        glowNativeChatComposer(attachmentScopeKey)
      }
      return focused
    },
    [focusInput, attachmentScopeKey]
  )

  const insertPastedTextOrFile = useNativeChatPastedTextFile({
    scopeKey: args.attachmentScopeKey ?? '',
    // Without a draft scope there is no draft for a pending paste to settle in.
    scopeEditor: args.attachmentScopeKey ? args.pastedTextEditor : null,
    resolveAttachmentOwner: args.resolveAttachmentOwner,
    insertTypedText: insertPastedText,
    setNotice: args.setNotice,
    longPasteThreshold: args.longPasteThreshold
  })
  const {
    handlePaste: handlePasteEvent,
    pasteFromClipboard,
    ...pasteParts
  } = useNativeChatComposerPaste({
    ...pasteArgs,
    insertTypedText: insertPastedTextOrFile
  })
  const editorInput = useCallback(() => textareaRef.current, [textareaRef])
  const attachGeneratedImage = useNativeChatGeneratedImageAttach(
    pasteParts,
    args.resolveAttachmentOwner,
    editorInput
  )

  useImperativeHandle(
    ref,
    () => ({
      insertAgentReferences: (references) => {
        const input = textareaRef.current
        if (!input || input.disabled || !input.insertAgentReferences || isComposing()) {
          return false
        }
        input.insertAgentReferences(references)
        input.focus()
        return true
      },
      isComposing,
      focus,
      resend: args.resend,
      insertTypedText,
      insertPastedText: insertPastedTextOrFile,
      acceptsText,
      appendText,
      appendQuote,
      handlePasteEvent,
      pasteFromClipboard,
      attachGeneratedImage,
      contains
    }),
    [
      textareaRef,
      isComposing,
      focus,
      args.resend,
      insertTypedText,
      insertPastedTextOrFile,
      acceptsText,
      appendText,
      appendQuote,
      handlePasteEvent,
      pasteFromClipboard,
      attachGeneratedImage,
      contains
    ]
  )
  return handlePasteEvent
}
