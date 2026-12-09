import type {
  AgentJournalMessageItem,
  AgentJournalSkillRef
} from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import { queuedEditTextForKeptImages } from '../../../../../../src/shared/native-chat/input/queued-messages/queued-message-edit'
import { appendReturnedDraftText } from '../../../../../../src/shared/native-chat/input/drafts/returned-draft-text'
import { mobileDraftImageOfBlock } from '../../input/queued-messages/mobile-queued-message-edit-draft'
import {
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import {
  restoreMobileNativeChatPickedSkills,
  setMobileNativeChatDraftText
} from '../drafts/mobile-native-chat-draft-store'

export type MobileReturnedMessageBlocks =
  | AgentJournalMessageItem['blocks']
  | readonly NativeChatBlock[]

/** Append a sent message's text, images and picked skills after what is typed; stable chip ids keep a repeat from doubling them. */
export function returnMobileNativeChatMessageToComposer(
  scopeKey: string,
  /** Unique to this message, so its images never collide with ones already attached. */
  attachmentIdPrefix: string,
  blocks: MobileReturnedMessageBlocks,
  skills: readonly AgentJournalSkillRef[] = []
): void {
  const imageIds: string[] = []
  const images = blocks.flatMap((block, index) => {
    if (block.type !== 'image-ref') {
      return []
    }
    const id = `${attachmentIdPrefix}-${index}`
    imageIds.push(id)
    return block.path ? [mobileDraftImageOfBlock(id, block)] : []
  })
  const held = readMobileNativeChatDraftInputs(scopeKey).images
  const added = images.filter((image) => !held.some(({ id }) => id === image.id))
  // `[Image #k]` counts every chip in the composer, so markers move past the images already there.
  const text = queuedEditTextForKeptImages(
    blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n'),
    imageIds,
    [...held, ...added].map(({ id }) => id)
  )
  setMobileNativeChatDraftText(scopeKey, (draft) => appendReturnedDraftText(draft, text))
  restoreMobileNativeChatPickedSkills(scopeKey, skills)
  if (added.length > 0) {
    updateMobileNativeChatDraftInputs(scopeKey, (current) => ({
      ...current,
      images: [...current.images, ...added]
    }))
  }
}
