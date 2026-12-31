// Each item's unsent comment, kept and saved with chat's drafts, so leaving the item or closing the app
// loses neither its words nor its photos. All of one bot's items share a row.
import { useEffect } from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  insertDictationText,
  type MobileDictationAnchor
} from '../../dictation/mobile-dictation-text-insertion'
import { loadMobileNativeChatDrafts } from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-persistence'
import {
  readMobileNativeChatDraftText,
  setMobileNativeChatDraftText
} from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import { executionHostOfBotsKey, pairedHostIdOfBotsKey } from '../core/host-bots-read'

/** The draft of the item a `botItemAskCardKey` names, a chat tab's scope so it is saved like one. */
export function botItemCommentDraftKey(itemKey: string): string {
  const [hostKey = '', botId, uid] = itemKey.split('\0')
  const executionHost = executionHostOfBotsKey(hostKey)
  const on = executionHost && executionHost !== LOCAL_EXECUTION_HOST_ID ? `${executionHost}:` : ''
  return `${pairedHostIdOfBotsKey(hostKey) ?? hostKey}\0bot-items:${on}${botId}\0${uid}`
}

export function useSavedBotItemCommentDrafts(draftKey: string): void {
  useEffect(() => {
    const [hostId = '', items = ''] = draftKey.split('\0')
    void loadMobileNativeChatDrafts(hostId, items)
  }, [draftKey])
}

export function botItemCommentEditor(draftKey: string) {
  let latest: string | undefined
  return {
    write(text: string) {
      latest = text
      setMobileNativeChatDraftText(draftKey, text)
    },
    capture(anchor: MobileDictationAnchor | null) {
      latest = readMobileNativeChatDraftText(draftKey)
      return {
        insert(text: string): boolean {
          if (readMobileNativeChatDraftText(draftKey) !== latest) {
            return false
          }
          setMobileNativeChatDraftText(draftKey, insertDictationText(latest, text, anchor).text)
          return true
        }
      }
    }
  }
}

/** Puts a dropped comment's words back in the box, after anything the owner has typed since. */
export function returnBotItemCommentDraft(draftKey: string, text: string): void {
  const draft = readMobileNativeChatDraftText(draftKey)
  // Whole lines only: a typed "Not yet" doesn't hold a refused "No".
  if (text.trim() && !`\n${draft}\n`.includes(`\n${text}\n`)) {
    setMobileNativeChatDraftText(draftKey, draft.trim() ? `${draft}\n${text}` : text)
  }
}
