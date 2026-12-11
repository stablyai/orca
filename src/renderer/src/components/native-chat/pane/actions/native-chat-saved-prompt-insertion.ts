import { nativeChatPrimaryComposer } from '../../composer/focus/native-chat-composer-destination'
import { insertNativeChatComposerDraftText } from '../../drafts/native-chat-composer-draft-insertion'

export function savedPromptDestination(root: HTMLElement | null) {
  const destination = nativeChatPrimaryComposer(root)
  return destination?.handle.acceptsText() && !destination.handle.isComposing?.()
    ? destination
    : null
}

export function insertSavedPrompt(
  root: HTMLElement | null,
  prompt: string,
  close: () => void
): void {
  const destination = savedPromptDestination(root)
  if (!destination) {
    return
  }
  close()
  insertNativeChatComposerDraftText(destination.scopeKey, prompt, { paragraph: true })
  destination.handle.focus({ caretAtEnd: true })
}
