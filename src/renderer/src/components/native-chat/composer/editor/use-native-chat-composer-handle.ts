import { useCallback, useImperativeHandle, type ForwardedRef } from 'react'
import type { ClipboardEventLike } from '../../paste/native-chat-clipboard-payload'
import type { NativeChatComposerHandle } from '../native-chat-composer-types'
import { useNativeChatComposerPaste } from '../../paste/use-native-chat-composer-paste'
import { useNativeChatGeneratedImageAttach } from '../../paste/use-native-chat-generated-image-attach'
import type { UseNativeChatComposerPasteArgs } from '../../paste/native-chat-composer-paste-options'
import { useNativeChatTypedInsertion } from './use-native-chat-typed-insertion'
import {
  useNativeChatAddressPreviews,
  type NativeChatAddressPreviewsState
} from '../../attachments/previews/use-native-chat-address-previews'
import { useNativeChatPastedTextFile } from '../../paste/use-native-chat-pasted-text-file'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { glowNativeChatComposer } from '../../native-chat-composer-glow'
import { stripNativeChatAddedText } from '../controls/native-chat-hidden-characters'

type UseNativeChatComposerHandleArgs = Parameters<typeof useNativeChatTypedInsertion>[0] &
  Omit<UseNativeChatComposerPasteArgs, 'insertTypedText'> & {
    /** Intake only: captured with the paste action, never consulted during settlement. */
    resend?: NativeChatComposerHandle['resend']
    draft?: string
    /** Chat composer only; an item comment box just takes the paste. */
    addressPreviewsEnabled?: boolean
    /** A structured chat's editor while it shows this scope, where a long paste saved as a file lands. */
    pastedTextEditor: (() => NativeChatComposerInput | null) | null
    /** Text this long pastes as a "Pasted text" file; defaults to chat's. */
    longPasteThreshold?: number
  }

/** Typed and pasted insertion and its address previews share the composer lifetime. */
export function useNativeChatComposerHandle(
  ref: ForwardedRef<NativeChatComposerHandle>,
  args: UseNativeChatComposerHandleArgs
): {
  handlePasteEvent: (event: ClipboardEventLike) => void
  addressPreviews: NativeChatAddressPreviewsState
} {
  const {
    textareaRef,
    draft = '',
    isComposing,
    setDraft,
    setActiveSuggestion,
    addressPreviewsEnabled = false,
    ...pasteArgs
  } = args
  const addressPreviews = useNativeChatAddressPreviews({
    scopeKey: args.attachmentScopeKey ?? '',
    draft,
    inputRef: textareaRef,
    enabled: addressPreviewsEnabled
  })
  const { onTextPasted } = addressPreviews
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

  const insertPreviewableText = useCallback(
    (text: string): boolean => {
      if (!insertPastedText(text)) {
        return false
      }
      onTextPasted(text)
      return true
    },
    [insertPastedText, onTextPasted]
  )
  const insertPastedTextOrFile = useNativeChatPastedTextFile({
    scopeKey: args.attachmentScopeKey ?? '',
    // Without a draft scope there is no draft for a pending paste to settle in.
    scopeEditor: args.attachmentScopeKey ? args.pastedTextEditor : null,
    resolveAttachmentOwner: args.resolveAttachmentOwner,
    insertTypedText: insertPreviewableText,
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
      handlePasteEvent,
      pasteFromClipboard,
      attachGeneratedImage,
      contains
    ]
  )
  return { handlePasteEvent, addressPreviews }
}
