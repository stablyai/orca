import {
  readBrowserAttachmentFile,
  releaseBrowserAttachmentFiles
} from '@/lib/files/drop/browser-attachment-files'
import { basename } from '@/lib/path'
import { readRuntimeFileBytes } from '@/runtime/files/reads/runtime-paged-file-read'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import {
  nativeChatAttachFailedNotice,
  nativeChatAttachmentOwnerChangedNotice,
  nativeChatAttachmentUnreadableNotice
} from './native-chat-attachment-notices'
import type { NativeChatAttachmentOwner } from '../uploads/native-chat-attachment-owner'
import {
  stageNativeChatDraftFile,
  startNativeChatStagedUploads
} from '../../drafts/native-chat-draft-attachment-staging'
import {
  BOT_GROUP_DRAFT_SCOPE_PREFIX,
  BOT_ITEM_COMMENT_DRAFT_SCOPE_PREFIX,
  structuredAgentSessionDraftScopeKey
} from '../../drafts/native-chat-draft-scope'
import {
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  isCommittedAgentSessionAttachmentPath
} from '../../../../../../shared/agent-session/agent-session-attachments'
import { isAgentInlineImagePath } from '../../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import { nativeChatPendingAttachmentScope } from '../chips/native-chat-pending-attachment-scopes'
import type {
  NativeChatAttachmentFocusOptions,
  NativeChatResolvedPathOptions
} from '../uploads/native-chat-resolved-path-ownership'
import {
  attachNativeChatSessionAttachmentPaths,
  type NativeChatPendingAttachmentChips,
  type NativeChatReservedAttachment
} from './native-chat-session-attachment-drop'

export async function attachNativeChatLocalAttachmentPaths(args: {
  reserved: NativeChatReservedAttachment[]
  owner: NativeChatAttachmentOwner
  draftScopeKey?: string
  chips: NativeChatPendingAttachmentChips
  options?: NativeChatAttachmentFocusOptions
  claimedPaths: Set<string>
  isAbandoned: () => boolean
  ownerStillCurrent: () => boolean
  attachResolvedPaths: (
    paths: string[],
    connectionId?: string | null,
    options?: NativeChatResolvedPathOptions
  ) => void
  setNotice: (notice: string | null) => void
}): Promise<void> {
  const {
    reserved,
    owner,
    draftScopeKey,
    chips,
    options,
    claimedPaths,
    isAbandoned,
    ownerStillCurrent,
    attachResolvedPaths,
    setNotice
  } = args
  // Remote bot item comments and bot groups stage images in the background and keep non-image docs on eager upload.
  if (
    owner.kind === 'runtime-session' &&
    (draftScopeKey?.startsWith(BOT_ITEM_COMMENT_DRAFT_SCOPE_PREFIX) ||
      draftScopeKey?.startsWith(BOT_GROUP_DRAFT_SCOPE_PREFIX))
  ) {
    const fileReserved = reserved.filter(({ path }) => !isAgentInlineImagePath(path))
    if (fileReserved.length > 0) {
      const imageReserved = reserved.filter(({ path }) => isAgentInlineImagePath(path))
      await Promise.all([
        imageReserved.length > 0
          ? attachNativeChatLocalAttachmentPaths({ ...args, reserved: imageReserved })
          : undefined,
        attachNativeChatSessionAttachmentPaths({
          pending: fileReserved,
          owner,
          chips,
          options,
          isAbandoned,
          ownerStillCurrent,
          setNotice
        })
      ])
      return
    }
  }
  const pending = [...reserved]
  try {
    if (pending.length === 0) {
      return
    }
    const readable: typeof pending = []
    const failedImages: string[] = []
    for (const entry of pending) {
      if (isAbandoned()) {
        return
      }
      if (!ownerStillCurrent()) {
        setNotice(nativeChatAttachmentOwnerChangedNotice())
        return
      }
      const browserFile = readBrowserAttachmentFile(entry.path)
      const preserveImage =
        owner.kind === 'local' &&
        !!owner.structuredSessionId &&
        !browserFile &&
        isAgentInlineImagePath(entry.path)
      try {
        if (preserveImage) {
          const access = userNamedFileAccess()
          if (isCommittedAgentSessionAttachmentPath(entry.path)) {
            // Exports can look like store files. Only the owning desktop can certify membership.
            const { isLocalChatAttachment } = await window.api.fs.stat({
              filePath: entry.path,
              access,
              checkLocalChatAttachment: true
            })
            if (isAbandoned() || !ownerStillCurrent()) {
              break
            }
            if (isLocalChatAttachment) {
              readable.push(entry)
              continue
            }
          }
          // The selected file can be a clipboard temporary file. Only the chat's snapshot
          // survives its removal, and copying the original keeps alpha and animation intact.
          const read = await readRuntimeFileBytes(
            { target: { kind: 'local' }, filePath: entry.path, access },
            AGENT_SESSION_ATTACHMENT_MAX_BYTES
          )
          if (isAbandoned() || !ownerStillCurrent()) {
            break
          }
          if (read.kind !== 'ok') {
            throw new Error('Image cannot be read into the attachment store')
          }
          const path = await window.api.fs.saveConvertedImage({
            name: basename(entry.path),
            bytes: read.bytes,
            destination: 'chat-store',
            preserveOriginal: true
          })
          if (isAbandoned() || !ownerStillCurrent()) {
            break
          }
          readable.push({ ...entry, path })
        } else {
          if (!browserFile) {
            await window.api.fs.stat({ filePath: entry.path, access: userNamedFileAccess() })
          }
          readable.push(entry)
        }
      } catch {
        if (preserveImage) {
          if (isAbandoned() || !ownerStillCurrent()) {
            break
          }
          failedImages.push(basename(entry.path))
        }
        chips.drop(entry.chipId)
      }
    }
    if (isAbandoned()) {
      return
    }
    if (!ownerStillCurrent()) {
      setNotice(nativeChatAttachmentOwnerChangedNotice())
      return
    }
    if (readable.length === 0) {
      setNotice(
        failedImages.length
          ? nativeChatAttachFailedNotice(failedImages)
          : nativeChatAttachmentUnreadableNotice()
      )
      return
    }
    const prepared = pending.splice(0)
    const retainedPaths = new Set<string>()
    readable.forEach(({ path }) => claimedPaths.add(path))
    attachResolvedPaths(
      readable.map(({ path }) => path),
      undefined,
      {
        ...options,
        destinationIsCurrent: ownerStillCurrent,
        operation: {
          apply: (insertReferences) => {
            const completion = { focus: false, insertReferences }
            let attached = false
            const stagingScope =
              owner.kind === 'local'
                ? owner.stagingScope
                : owner.kind === 'runtime-session'
                  ? (draftScopeKey ?? structuredAgentSessionDraftScopeKey(owner.sessionId))
                  : undefined
            const uploads = new Map<string, string[]>()
            for (const { path, chipId } of readable) {
              const scope = stagingScope
                ? nativeChatPendingAttachmentScope(stagingScope, chipId)
                : null
              const retained = isAgentInlineImagePath(path)
                ? chips.resolve(chipId, path, undefined, completion)
                : chips.attachReferences([{ id: chipId, path }], completion)
              if (retained && scope) {
                retainedPaths.add(path)
                stageNativeChatDraftFile(scope, path)
                if (owner.kind === 'runtime-session') {
                  const batch = uploads.get(scope) ?? []
                  batch.push(path)
                  uploads.set(scope, batch)
                }
              }
              attached = retained || attached
            }
            if (owner.kind === 'runtime-session') {
              uploads.forEach((paths, s) => void startNativeChatStagedUploads(s, owner, paths))
            }
            return attached
          },
          cancel: () => {
            prepared.forEach(({ chipId }) => chips.drop(chipId))
            releaseBrowserAttachmentFiles(
              readable.filter(({ path }) => !retainedPaths.has(path)).map(({ path }) => path)
            )
          }
        }
      }
    )
    if (failedImages.length) {
      setNotice(nativeChatAttachFailedNotice(failedImages))
    }
  } catch {
    setNotice(nativeChatAttachmentUnreadableNotice())
  } finally {
    for (const { chipId } of pending) {
      chips.drop(chipId)
    }
  }
}
