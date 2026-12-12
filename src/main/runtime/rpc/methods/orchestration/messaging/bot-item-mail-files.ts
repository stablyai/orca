// `send --to bot:<name> --file`: files sent with mail to a bot, admitted as its comments' are into
// the chat the mail goes to (the item's, a named --chat, or Home). Images go with the mail as the
// chat's image blocks; other files join the body as `@path`. A paired Orca's files arrive already
// uploaded to this store.
import { isAgentInlineImagePath } from '../../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import { formatNativeChatFileReference } from '../../../../../../shared/native-chat/input/composer/agent-image-paste'
import { parseBotAddress, botOfAddress } from '../../../../../../shared/bot-roster'
import { admitBotItemCommentAttachments } from '../../../../../bots/bot-item-comment-attachments'
import { BotItemError } from '../../../../../bots/bot-item-error'
import { botHomeMailSession } from '../../../../../bots/bot-mail-chat'
import { botChatTakingMailRecordId } from './bot-chat-address'
import {
  getAgentSessionAttachmentClaimReleaser,
  getAgentSessionAttachmentClaimer,
  getAgentSessionAttachmentStore
} from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { parseAgentSessionAttachmentStorePath } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { botChatTakingMail } from '../../bots-chats'

type ItemMail = {
  to: string
  params: { item?: string; body?: string; files?: string[] }
  attachments?: readonly string[]
  images?: readonly string[]
}

type ItemMailFiles<T> = { mail: T; discard: () => Promise<void> }

/** `chat` is the chat `routeBotMail` chose for the mail: the item's, a named `--chat`, or undefined
 *  for Home; the files are claimed for that same chat, so they never land in one chat while the mail
 *  goes to another. `roomSession` (a group member's send) replaces it: the mail is delivered to the
 *  target's chat in the room, so its files claim there, item or named chat notwithstanding. */
export async function withItemMailFiles<T extends ItemMail>(
  runtime: OrcaRuntimeService,
  mail: T,
  chat: string | undefined,
  roomSession?: string | null
): Promise<ItemMailFiles<T>> {
  const local = mail.params.files ?? []
  const uploaded = mail.attachments ?? []
  if (local.length === 0 && uploaded.length === 0) {
    return { mail, discard: async () => {} }
  }
  const name = parseBotAddress(mail.to)
  const bot = name === null ? undefined : botOfAddress(runtime.bots.list(), name)
  if (!bot) {
    throw new OrchestrationError(
      'invalid_argument',
      '--file goes with --to bot:<name>: the files join that mail in its chat. Nothing was sent.'
    )
  }
  await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  const others = uploaded.filter((path) => !isAgentInlineImagePath(path))
  const body = [mail.params.body?.trimEnd(), others.map(formatNativeChatFileReference).join('\n')]
    .filter(Boolean)
    .join('\n\n')
  const store = getAgentSessionAttachmentStore()
  const createdUploads: string[] = []
  try {
    const { text, images, claimed, insertedUploadIds } = await admitBotItemCommentAttachments(
      {
        store,
        local: local.length > 0,
        claim: getAgentSessionAttachmentClaimer(),
        // The item's chat closing after it was chosen refuses the mail, which can no longer reach it.
        chat: async () =>
          roomSession
            ? { sessionId: roomSession, title: null }
            : chat === undefined
              ? { sessionId: await botHomeMailSession(runtime, bot), title: null }
              : botChatTakingMail(runtime, bot, botChatTakingMailRecordId(chat) ?? chat)
      },
      body,
      uploaded.filter(isAgentInlineImagePath),
      local,
      (path) => createdUploads.push(path)
    )
    const ownedIds = new Set(
      createdUploads.flatMap((path) => {
        const uploadId = parseAgentSessionAttachmentStorePath(store?.rootDir ?? '', path)?.uploadId
        return uploadId ? [uploadId] : []
      })
    )
    const releasable = (insertedUploadIds ?? []).filter((uploadId) => ownedIds.has(uploadId))
    return {
      mail: {
        ...mail,
        params: { ...mail.params, body: text },
        images: images.map(({ path }) => path)
      },
      discard: async () => {
        try {
          if (claimed && releasable.length > 0) {
            await getAgentSessionAttachmentClaimReleaser()?.(claimed.sessionId, releasable)
          }
        } finally {
          await Promise.all(createdUploads.map((path) => store?.discardCommittedUpload(path)))
        }
      }
    }
  } catch (error) {
    await Promise.all(createdUploads.map((path) => store?.discardCommittedUpload(path)))
    if (error instanceof BotItemError) {
      throw new OrchestrationError('invalid_argument', `${error.message} Nothing was sent.`)
    }
    throw error
  }
}

/** The mail's body with its images named as `@path` too, for mail that carries no image blocks. */
export function itemMailFilesBody(mail: Pick<ItemMail, 'params' | 'images'>): string {
  const images = (mail.images ?? []).map(formatNativeChatFileReference).join('\n')
  return [mail.params.body?.trimEnd(), images].filter(Boolean).join('\n\n')
}
