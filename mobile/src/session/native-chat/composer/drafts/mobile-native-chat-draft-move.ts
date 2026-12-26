import { moveMobileNativeChatDraftAnnotations } from '../annotations/mobile-native-chat-draft-annotations'
import { saveMobileNativeChatAnnotations } from '../annotations/mobile-native-chat-annotations-persistence'
import { appendReturnedDraftText } from '../../../../../../src/shared/native-chat/input/drafts/returned-draft-text'
import { queuedEditTextForKeptImages } from '../../../../../../src/shared/native-chat/input/queued-messages/queued-message-edit'
import { moveMobileNativeChatInFlightSends } from '../delivery/mobile-native-chat-in-flight-sends'
import {
  moveMobileNativeChatOfflineSends,
  readMobileNativeChatOfflineSends
} from '../delivery/mobile-native-chat-offline-sends'
import {
  closeMobileNativeChatEditInputs,
  hasMobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs
} from './mobile-native-chat-draft-inputs'
import { saveMobileNativeChatDraft } from './mobile-native-chat-draft-persistence'
import {
  notifyMobileNativeChatDrafts,
  readMobileNativeChatDraft,
  readMobileNativeChatDraftSkills,
  takeMobileNativeChatDrafts,
  typedMobileNativeChatDraft,
  writeMobileNativeChatDraft,
  writeMobileNativeChatDraftSkills
} from './mobile-native-chat-draft-table'

/** Everything unsent in one tab goes to another, after what that one holds. */
export function moveMobileNativeChatTabDraft(from: string, to: string): void {
  if (
    !hasMobileNativeChatDraftDestination(from) &&
    readMobileNativeChatOfflineSends(from).length === 0
  ) {
    return
  }
  const imageIds = (scope: string) =>
    readMobileNativeChatDraftInputs(scope).images.map((image) => image.id)
  const movedImages = imageIds(from)
  const taken = takeMobileNativeChatDrafts(from)
  moveMobileNativeChatDraftAnnotations(from, to)
  closeMobileNativeChatEditInputs(from, to)
  for (const { question, draft, skills } of taken) {
    if (!typedMobileNativeChatDraft(draft)?.text) {
      continue
    }
    const text = queuedEditTextForKeptImages(draft.text, movedImages, imageIds(to))
    const held = typedMobileNativeChatDraft(readMobileNativeChatDraft(to, question))
    const merged = held?.text
      ? {
          ...held,
          omitFromHistory: held.omitFromHistory || draft.omitFromHistory,
          text: appendReturnedDraftText(held.text, text, { preserveConversationCommands: true }),
          editGeneration: held.editGeneration + 1
        }
      : { ...draft, text }
    writeMobileNativeChatDraft(to, merged, question)
    const picks = [...readMobileNativeChatDraftSkills(to, question), ...skills]
    writeMobileNativeChatDraftSkills(to, question, [
      ...new Map(picks.map((skill) => [skill.path, skill])).values()
    ])
  }
  moveMobileNativeChatInFlightSends(from, to)
  moveMobileNativeChatOfflineSends(from, to)
  saveMobileNativeChatDraft(to, 'immediate', true)
  saveMobileNativeChatAnnotations(to, 'immediate')
  notifyMobileNativeChatDrafts()
}
