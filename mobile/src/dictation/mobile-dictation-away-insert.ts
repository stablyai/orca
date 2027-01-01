import {
  persistDurableDraftFields,
  loadDurableDraftFields,
  updateDurableDraftField
} from '../drafts/durable-draft-fields'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { editMobileNativeChatDraft } from '../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import { mobileNativeChatDraftTakesWords } from '../session/native-chat/composer/drafts/mobile-native-chat-draft-table'
import { terminalInputSend } from '../terminal/host-operations/mobile-terminal-operations'
import {
  buildTerminalSendParams,
  TERMINAL_INPUT_SEND_OPTIONS
} from '../terminal/input-delivery/terminal-send-request'
import { insertDictationText } from './mobile-dictation-text-insertion'

// An item comment or answer has its own draft, outside the chat's tab.
export type MobileDictationDraftWriter = {
  insert: (text: string) => boolean
  /** False once the draft no longer holds this dictation, so an open field refuses its words too. */
  owns?: () => boolean
  release?: () => void
}

// Where a dictation's words go when its screen is gone or behind another: the chat's draft, or the terminal's input.
export type MobileDictationAwayTarget =
  | {
      readonly field: 'chat'
      readonly scope: string
      readonly question?: string | null
      readonly writer?: MobileDictationDraftWriter
    }
  | { readonly field: 'draft'; readonly draft: { readonly key: string; readonly field: string } }
  | { readonly field: 'live'; readonly handle: string }
  | null

// The draft keeps the words (never sent); a terminal gets them typed in, never Enter. False when they did not land.
export async function insertMobileDictationAway(
  owner: {
    readonly client: RpcClient | null
    readonly hostId: string
    readonly target: MobileDictationAwayTarget
  },
  text: string
): Promise<boolean> {
  const { target } = owner
  if (target?.field === 'draft') {
    const { key, field } = target.draft
    if (!(await loadDurableDraftFields(key, owner.hostId))) {
      return false
    }
    updateDurableDraftField(key, field, (current) => insertDictationText(current, text, null).text)
    return persistDurableDraftFields(key)
  }
  if (target?.field === 'chat') {
    if (target.writer) {
      return target.writer.insert(text)
    }
    if (!mobileNativeChatDraftTakesWords(target.scope, target.question ?? null)) {
      return false
    }
    editMobileNativeChatDraft(
      target.scope,
      (current) => insertDictationText(current, text, null).text,
      target.question ?? null
    )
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
        deviceToken: null,
        // Nobody sees what it asks by now. No question reads like this, so any holds the words back.
        requireInteractivePrompt: 'none'
      }),
      TERMINAL_INPUT_SEND_OPTIONS
    )
    return terminalInputSend.interpret(reply) === true
  } catch {
    return false
  }
}
