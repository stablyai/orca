import { botGroupOwnerMessageBlocks } from '../../../../../shared/bots/groups/bot-group'
import { pendingCommentImages } from '../../../../../shared/bots/items/bot-item-pending-comment-uploads'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'

export type BotGroupPendingPost = {
  id: string
  text: string
  images: string[]
  upload?: 'uploading' | 'failed'
  stalled?: true
  /** Held until an agent pick for a bot it addresses is saved. */
  savingPick?: true
}

export const botGroupPendingPostMessage = (post: BotGroupPendingPost): NativeChatMessage => ({
  id: post.id,
  role: 'user',
  blocks: botGroupOwnerMessageBlocks({
    text: post.text,
    images: pendingCommentImages(post.images)
  }),
  timestamp: null,
  source: 'transcript'
})

export type PendingUploadControl = {
  id: string
  decide: ((choice: 'retry' | 'discard') => void) | null
  stopWatch?: () => void
}

export function settlePendingDecision(
  active: PendingUploadControl | null,
  choice: 'retry' | 'discard'
): boolean {
  if (!active?.decide) {
    return false
  }
  const decide = active.decide
  active.decide = null
  decide(choice)
  return true
}

/** Holds a post while the agent picks for the bots it addresses are saved, with Dismiss on its row;
 *  false once the owner dismisses it or leaves the room. `onHeld` runs once its held row shows. */
export async function holdPostForPicks(
  active: PendingUploadControl | null,
  saving: Promise<void> | null,
  post: BotGroupPendingPost,
  show: (post: BotGroupPendingPost) => void,
  onHeld?: () => void
): Promise<boolean> {
  if (!active || !saving) {
    return true
  }
  const dismissed = new Promise<boolean>((resolve) => {
    active.decide = () => resolve(false)
  })
  show({ ...post, savingPick: true })
  onHeld?.()
  try {
    const held = await Promise.race([saving.then(() => true), dismissed])
    if (held) {
      show(post)
    }
    return held
  } finally {
    active.decide = null
  }
}
