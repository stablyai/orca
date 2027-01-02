// A group post's chat attachments, admitted on the group's host as chat and item comments admit
// theirs: images live in this host's attachment store under chat's limits, and every referenced
// upload is claimed for each current room member so it outlives individual turns and sweeps with the room.
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { botFailure, BotFailureError, type BotFailure } from '#shared/bots/core/bot-failure-copy'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotGroupMessage, BotGroupMessageImage } from '#shared/bots/groups/bot-group'
import { stripSentImagePromptMarkers } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import {
  agentSessionAttachmentReferences,
  isAgentSessionAttachmentPartFile
} from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import {
  getAgentSessionAttachmentStore,
  type AgentSessionAttachmentClaimer
} from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { storeUploadIds } from './bot-group-store-path-mask'
import {
  admitStoredAttachmentImages,
  claimAttachmentBody,
  copyLocalAttachmentToStore,
  hasAttachmentStoreReference,
  type BotAttachmentStore
} from '../chats/bot-attachment-images'

const GROUP_IMAGE_LABELS = {
  tooMany: 'groupImagesTooMany',
  tooLarge: 'groupImagesTooLarge',
  notStored: 'groupImageNotStored'
} as const

type BotGroupAttachmentDeps = {
  store: BotAttachmentStore | null
  /** This host's own window sent: a dropped on-disk image is copied in; paired clients name store paths only. */
  local: boolean
  claim: AgentSessionAttachmentClaimer | null
  /** Current room member sessions that keep referenced uploads alive. */
  memberSessionIds: readonly string[]
}

/** Validates, copies (when local), and claims every upload a group message names. */
export async function admitBotGroupMessageAttachments(
  deps: BotGroupAttachmentDeps,
  text: string,
  paths: readonly string[]
): Promise<BotGroupMessageImage[]> {
  const { store } = deps
  if (!store) {
    if (paths.length > 0 || hasAttachmentStoreReference(text)) {
      throw refused(botFailure('groupAttachmentsUnavailable'))
    }
    return []
  }
  const uniquePaths = [...new Set(paths)]
  const copies = deps.local
    ? await Promise.all(uniquePaths.map((path) => copyLocalAttachmentToStore(store, path, refused)))
    : uniquePaths
  // One image per attachment, in order, so [Image #N] markers and the byte limit see every one.
  const images = await admitStoredAttachmentImages(
    store,
    paths.map((path) => copies[uniquePaths.indexOf(path)]),
    GROUP_IMAGE_LABELS,
    refused
  )
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [
      { type: 'text', text },
      ...images.map(({ path }) => ({ type: 'image-ref' as const, path }))
    ]
  }
  if (agentSessionAttachmentReferences(store.rootDir, body).size === 0) {
    return images
  }
  if (!deps.claim || deps.memberSessionIds.length === 0) {
    throw refused(botFailure('groupAttachFailed'))
  }
  await claimAttachmentBody(deps.claim, deps.memberSessionIds, body, {
    logPrefix: '[bot-groups] claiming group message attachments failed',
    retry: botFailure('groupAttachFailed'),
    refused
  })
  return images
}

/** The files this host's store holds for the uploads `text` names. The store opens with the chat
 *  host, which `ensureHost` starts only when there is an upload to look up. */
export async function knownAttachmentPaths(
  text: string,
  ensureHost: () => Promise<unknown>
): Promise<string[]> {
  const uploadIds = storeUploadIds(text)
  if (uploadIds.size === 0) {
    return []
  }
  if (!getAgentSessionAttachmentStore()) {
    await ensureHost().catch(() => undefined)
  }
  const root = getAgentSessionAttachmentStore()?.rootDir
  if (!root) {
    return []
  }
  const paths = await Promise.all(
    Array.from(uploadIds, async (uploadId) => {
      const names = await readdir(join(root, uploadId)).catch(() => [])
      return names
        .filter((name) => !isAgentSessionAttachmentPartFile(name))
        .map((name) => join(root, uploadId, name))
    })
  )
  return paths.flat()
}

/** One-line summary for thread titles and sidebar previews, handling image-only posts. */
export function botGroupMessageSummary(message: Pick<BotGroupMessage, 'text' | 'images'>): string {
  const images = message.images ?? []
  const prose = stripSentImagePromptMarkers(message.text, images.length).replace(/\s+/g, ' ').trim()
  if (prose) {
    return prose
  }
  if (images.length === 1) {
    return images[0].name
  }
  return images.length > 1 ? `${images.length} images` : ''
}

function refused(failure: BotFailure): Error {
  return new BotFailureError(failure.code, failure.params)
}
