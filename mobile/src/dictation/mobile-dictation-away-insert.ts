import { editBotItemCommentScope } from '../bots/items/bot-item-comment-drafts'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { editMobileNativeChatDraft } from '../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import { mobileNativeChatDraftTakesWords } from '../session/native-chat/composer/drafts/mobile-native-chat-draft-table'
import { terminalInputSend } from '../terminal/host-operations/mobile-terminal-operations'
import {
  buildTerminalSendParams,
  TERMINAL_INPUT_SEND_OPTIONS
} from '../terminal/input-delivery/terminal-send-request'
import { insertDictationText } from './mobile-dictation-text-insertion'

// Where a dictation's words go when its screen is gone or behind another: the chat's draft, or the terminal's input.
export type MobileDictationAwayTarget =
  | {
      readonly field: 'chat'
      readonly scope: string
      readonly question?: string | null
      readonly answer?: { uid: string; release: () => void; insert: (text: string) => boolean }
    }
  | { readonly field: 'live'; readonly handle: string }
  | null

// The draft keeps the words (never sent); a terminal gets them typed in, never Enter. False when they did not land.
export async function insertMobileDictationAway(
  owner: {
    readonly client: RpcClient | null
    readonly target: MobileDictationAwayTarget
  },
  text: string
): Promise<boolean> {
  const { target } = owner
  if (target?.field === 'chat') {
    if (target.answer) {
      return target.answer.insert(text)
    }
    if (!mobileNativeChatDraftTakesWords(target.scope, target.question ?? null)) {
      return false
    }
    const append = (current: string) => insertDictationText(current, text, null).text
    if (!editBotItemCommentScope(target.scope, append)) {
      editMobileNativeChatDraft(target.scope, append, target.question ?? null)
    }
    return true
  }
  if (target?.field !== 'live' || !owner.client) {
    return false
  }
  try {
    const reply = await terminalInputSend.request(
      owner.client,
      buildTerminalSendParams({
        terminal: target.handle,
        text,
        enter: false,
        // No phone identity: a phone may only claim a terminal it is watching, and this one is off screen; the words go in as plain typed input.
        deviceToken: null
      }),
      TERMINAL_INPUT_SEND_OPTIONS
    )
    return terminalInputSend.interpret(reply) === true
  } catch {
    return false
  }
}
