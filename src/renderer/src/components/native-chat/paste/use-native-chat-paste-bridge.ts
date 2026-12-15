import { nativeChatComposerDestination } from '../composer/focus/native-chat-composer-destination'
import { useCallback, useEffect, type RefObject } from 'react'

import { toast } from 'sonner'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import {
  NativeChatPasteRequest,
  findNativeChatPasteField,
  nativeChatPasteUnavailableNotice,
  NATIVE_CHAT_PASTE_REQUEST_EVENT
} from '@/components/native-chat/paste/native-chat-paste-request'
import { APP_MENU_PASTE_EVENT } from '@/lib/clipboard/menu/app-menu-paste'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { pasteTextIntoTextControl } from '@/lib/text-input/paste/text-control-paste'
import { TEXT_CONTROL_PASTE_MAX_BYTES } from '@/lib/text-input/paste/text-control-paste-model'
import type { NativeChatComposerHandle } from '../composer/native-chat-composer-types'
import { pasteNativeChatPlainTextOnMacChord } from './native-chat-plain-text-paste-chord'

type NativeChatPasteBridgeRefs = {
  rootRef: RefObject<HTMLDivElement | null>
  composerRef: RefObject<NativeChatComposerHandle | null>
  /** Paste here while the question card owns input and the composer is unmounted. */
  questionAnswerInputRef?: RefObject<HTMLInputElement | HTMLTextAreaElement | null>
}

function canPasteIntoAnswerInput(input: HTMLInputElement | HTMLTextAreaElement): boolean {
  return input.isConnected && !input.disabled && !input.closest('[hidden], [inert]')
}

/** Text only: the menu paste of a focused answer goes native instead, so its files attach there. */
function pasteClipboardTextInto(
  input: HTMLInputElement | HTMLTextAreaElement,
  stillTarget: () => boolean
): void {
  const canContinue = () => canPasteIntoAnswerInput(input) && stillTarget()
  if (!canContinue()) {
    return
  }
  void (async () => {
    const text = await window.api.ui
      .readClipboardText({ maxBytes: TEXT_CONTROL_PASTE_MAX_BYTES })
      .catch(() => '')
    if (text.length > 0 && canContinue()) {
      await pasteTextIntoTextControl(input, text, {
        source: 'programmatic',
        canContinue
      })
    }
  })()
}

export function useNativeChatPasteBridge({
  rootRef,
  composerRef,
  questionAnswerInputRef
}: NativeChatPasteBridgeRefs): (origin?: HTMLTextAreaElement) => void {
  const pasteClipboardIntoComposer = useCallback(
    (origin?: HTMLTextAreaElement, mode: 'paste' | 'paste-and-match-style' = 'paste') => {
      if (origin) {
        if (findNativeChatPasteField(origin, rootRef.current) === origin) {
          origin.focus({ preventScroll: true })
          if (isWebClientLocation()) {
            origin.dispatchEvent(new NativeChatPasteRequest())
          } else {
            window.api.ui.performNativePaste({ mode })
          }
        } else {
          toast.error(nativeChatPasteUnavailableNotice())
        }
        return
      }
      if (nativeChatComposerDestination(rootRef.current, composerRef.current)) {
        nativeChatComposerDestination(rootRef.current, composerRef.current)?.pasteFromClipboard()
        return
      }
      const answerInput = questionAnswerInputRef?.current
      if (answerInput && canPasteIntoAnswerInput(answerInput)) {
        pasteClipboardTextInto(answerInput, () => questionAnswerInputRef?.current === answerInput)
      }
    },
    [composerRef, questionAnswerInputRef, rootRef]
  )

  // Capture at the pane so composer remounts cannot miss image pastes.
  useEffect(() => {
    const root = rootRef.current
    if (!root) {
      return
    }
    const onPaste = (event: ClipboardEvent): void => {
      if (event.defaultPrevented) {
        return
      }
      if (isEditableTarget(event.target)) {
        if (
          event.target instanceof Node &&
          nativeChatComposerDestination(rootRef.current, composerRef.current)?.contains(
            event.target
          )
        ) {
          nativeChatComposerDestination(rootRef.current, composerRef.current)?.handlePasteEvent(
            event
          )
        }
        return
      }
      const composer = nativeChatComposerDestination(rootRef.current, composerRef.current)
      if (composer) {
        composer.handlePasteEvent(event)
        event.preventDefault()
        return
      }
      const answerInput = questionAnswerInputRef?.current
      if (answerInput && canPasteIntoAnswerInput(answerInput)) {
        const text = event.clipboardData?.getData('text/plain')
        event.preventDefault()
        if (text) {
          void pasteTextIntoTextControl(answerInput, text, {
            source: 'programmatic',
            canContinue: () =>
              questionAnswerInputRef?.current === answerInput &&
              canPasteIntoAnswerInput(answerInput)
          })
        }
      }
      // Without mounted inputs, leave paste unclaimed so the chat cover shows its refusal.
    }
    // Chromium may target a stale selection in another pane or the body.
    const onOwnedPaste = (event: ClipboardEvent): void => {
      const field = findNativeChatPasteField(document.activeElement, root)
      if (event.defaultPrevented || !field) {
        return
      }
      field.focus({ preventScroll: true })
      if (event.target !== field) {
        field.dispatchEvent(new NativeChatPasteRequest(event))
        event.preventDefault()
      }
    }
    // Named-pane paste requests carry no clipboard event data.
    const onPasteRequest = (event: Event): void => {
      const answerInput = questionAnswerInputRef?.current
      if (
        nativeChatComposerDestination(rootRef.current, composerRef.current) ||
        (answerInput && canPasteIntoAnswerInput(answerInput))
      ) {
        event.preventDefault()
        pasteClipboardIntoComposer()
      }
    }
    const onAppMenuPaste = (event: Event & { detail?: unknown }): void => {
      if (event.defaultPrevented) {
        return
      }
      const activeElement = document.activeElement
      // Leave focused frames (e.g. `::orca-visual`) unclaimed so native paste reaches their inputs.
      if (
        !(activeElement instanceof Element) ||
        !root.contains(activeElement) ||
        activeElement instanceof HTMLIFrameElement
      ) {
        return
      }
      const field = findNativeChatPasteField(activeElement, root)
      if (field) {
        event.preventDefault()
        pasteClipboardIntoComposer(
          field,
          event.detail === 'paste-and-match-style' ? 'paste-and-match-style' : 'paste'
        )
        return
      }
      const answerInput = questionAnswerInputRef?.current
      // A focused answer owns paste even while a queued-message editor is open; native, so it takes files.
      if (answerInput && activeElement === answerInput) {
        event.preventDefault()
        if (isWebClientLocation()) {
          pasteClipboardTextInto(answerInput, () => questionAnswerInputRef?.current === answerInput)
        } else {
          window.api.ui.performNativePaste({
            mode: event.detail === 'paste-and-match-style' ? 'paste-and-match-style' : 'paste'
          })
        }
        return
      }
      if (
        isEditableTarget(activeElement) &&
        !nativeChatComposerDestination(rootRef.current, composerRef.current)?.contains(
          activeElement
        )
      ) {
        return
      }
      onPasteRequest(event)
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (isEditableTarget(event.target)) {
        pasteNativeChatPlainTextOnMacChord(event)
      }
    }

    window.addEventListener('paste', onOwnedPaste, true)
    root.addEventListener('paste', onPaste, { capture: true })
    root.addEventListener('keydown', onKeyDown)
    root.addEventListener(NATIVE_CHAT_PASTE_REQUEST_EVENT, onPasteRequest)
    window.addEventListener(APP_MENU_PASTE_EVENT, onAppMenuPaste)
    return () => {
      window.removeEventListener('paste', onOwnedPaste, true)
      root.removeEventListener('paste', onPaste, { capture: true })
      root.removeEventListener('keydown', onKeyDown)
      root.removeEventListener(NATIVE_CHAT_PASTE_REQUEST_EVENT, onPasteRequest)
      window.removeEventListener(APP_MENU_PASTE_EVENT, onAppMenuPaste)
    }
  }, [composerRef, pasteClipboardIntoComposer, questionAnswerInputRef, rootRef])

  return pasteClipboardIntoComposer
}
