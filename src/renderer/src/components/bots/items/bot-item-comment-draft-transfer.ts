import type { BotItemHeldAnswer } from '../../../../../shared/bots/bot-item-held-answers'
import { moveNativeChatComposerDraft } from '../../native-chat/drafts/native-chat-composer-draft-move'
import { subscribeToNativeChatComposerDraftSave } from '../../native-chat/drafts/native-chat-composer-draft-persistence'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '../../native-chat/drafts/native-chat-composer-draft-store'
import { returnBotItemHeldAnswer } from './bot-item-held-answers'

export function hasBotItemCommentDraft(scope: string): boolean {
  const draft = readNativeChatComposerDraft(scope)
  return draft.text !== '' || draft.images.length > 0
}

// A full journal leaves the original answer in place until its live copy is saved, sent or cleared.
const pending = new Map<string, { stop: () => void; retire: () => void }>()

function retireAfterSave(scope: string, retire: () => void): void {
  const stopSave = subscribeToNativeChatComposerDraftSave(scope, finish)
  const stopDraft = subscribeToNativeChatComposerDraft(scope, () => {
    if (!hasBotItemCommentDraft(scope)) {
      finish()
    }
  })
  function stop(): void {
    pending.delete(scope)
    stopSave()
    stopDraft()
  }
  function finish(): void {
    stop()
    retire()
  }
  pending.set(scope, { stop, retire })
}

export function moveBotItemCommentDraft(source: string, destination: string): void {
  // Moving clears the intermediate box synchronously. Only the new box can retire the answer.
  const transfer = pending.get(source)
  transfer?.stop()
  moveNativeChatComposerDraft(source, destination)
  if (transfer) {
    retireAfterSave(destination, transfer.retire)
  }
}

export function restoreBotItemAnswer(
  scope: string,
  answer: BotItemHeldAnswer,
  retire: () => void
): void {
  const saved = returnBotItemHeldAnswer(scope, answer)
  if (!hasBotItemCommentDraft(scope)) {
    return
  }
  if (saved) {
    retire()
  } else {
    retireAfterSave(scope, retire)
  }
}
