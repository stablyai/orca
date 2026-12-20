import {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useState,
  type ForwardedRef
} from 'react'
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
import { useNativeChatScreenshotCapture } from '../controls/use-native-chat-screenshot-capture'
import { isMacPlatform } from '../../pane/routing/native-chat-shortcut'
import { nativeChatAttachmentOwnerUnchanged } from '../../attachments/uploads/native-chat-resolved-path-ownership'

type UseNativeChatComposerHandleArgs = Parameters<typeof useNativeChatTypedInsertion>[0] &
  Omit<UseNativeChatComposerPasteArgs, 'insertTypedText'> & {
    /** Intake only: captured with the paste action, never consulted during settlement. */
    resend?: NativeChatComposerHandle['resend']
    /** A structured chat's editor while it shows this scope, where a long paste saved as a file lands. */
    pastedTextEditor: (() => NativeChatComposerInput | null) | null
    /** Text this long pastes as a "Pasted text" file; defaults to chat's. */
    longPasteThreshold?: number
  }

type NativeChatComposerHandleResult = {
  handlePasteEvent: (event: ClipboardEventLike) => void
  screenshot: {
    onScreenshot?: () => void
    screenshotDisabled: boolean
    screenshotUploadsBeforeSend: boolean
    isCapturingScreenshot: boolean
  }
}

/** Expose typed/pasted insertion and screenshot controls to pane routing. */
export function useNativeChatComposerHandle(
  ref: ForwardedRef<NativeChatComposerHandle>,
  args: UseNativeChatComposerHandleArgs
): NativeChatComposerHandleResult {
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
  const attachScreenshot = useCallback(
    (png: Uint8Array): void => {
      const clipboardData = new DataTransfer()
      clipboardData.items.add(
        new File([new Uint8Array(png)], 'Screenshot.png', { type: 'image/png' })
      )
      // Reuse the exact image-paste path: pending chip, byte-bounded save, remote upload and draft.
      const event = {
        clipboardData,
        defaultPrevented: false,
        preventDefault: (): void => {
          event.defaultPrevented = true
        }
      }
      handlePasteEvent(event)
    },
    [handlePasteEvent]
  )
  const focusAfterScreenshot = useCallback((): void => {
    focus({ caretAtEnd: true })
  }, [focus])
  const resolveScreenshotOwner = args.resolveAttachmentOwner
  const [screenshotOwner, setScreenshotOwner] = useState(resolveScreenshotOwner)
  useLayoutEffect(() => {
    setScreenshotOwner((current) => {
      const next = resolveScreenshotOwner()
      if (current.kind === 'not-ready' && next.kind === 'not-ready') {
        return current.notice === next.notice ? current : next
      }
      if (current.kind === 'not-ready' || next.kind === 'not-ready') {
        return next
      }
      return nativeChatAttachmentOwnerUnchanged(current, next) ? current : next
    })
  }, [resolveScreenshotOwner])
  const screenshotDisabled =
    args.disabled === true || args.acceptsImages === false || screenshotOwner.kind === 'not-ready'
  const screenshotUploadsBeforeSend =
    screenshotOwner.kind === 'remote' || screenshotOwner.kind === 'runtime-session'
  const screenshotOwnerReady = useCallback(
    () => resolveScreenshotOwner().kind !== 'not-ready',
    [resolveScreenshotOwner]
  )
  const screenshot = useNativeChatScreenshotCapture({
    capture: isMacPlatform() ? window.api.nativeChat.captureInteractiveScreenshot : undefined,
    disabled: screenshotDisabled,
    ownerReady: screenshotOwnerReady,
    attachScreenshot,
    focusComposer: focusAfterScreenshot,
    setNotice: args.setNotice
  })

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
  return {
    handlePasteEvent,
    screenshot: {
      onScreenshot: screenshot.supported ? screenshot.start : undefined,
      screenshotDisabled,
      screenshotUploadsBeforeSend,
      isCapturingScreenshot: screenshot.capturing
    }
  }
}
