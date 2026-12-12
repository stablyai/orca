import {
  readBrowserAttachmentFile,
  releaseBrowserAttachmentFiles
} from '@/lib/files/drop/browser-attachment-files'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { decodeBase64Bytes } from '@/lib/base64-bytes'
import { isAgentSessionAttachmentStorePath } from '../../../../../../shared/agent-session/agent-session-attachments'
import {
  CLIPBOARD_IMAGE_MAX_SOURCE_BYTES,
  assertClipboardImageBase64LengthWithinLimit,
  assertClipboardImageByteLengthWithinLimit,
  assertClipboardImageDimensionsWithinLimit
} from '../../../../../../shared/clipboard/clipboard-image'
import { detectImageFileSignature } from '../../../../../../shared/file-content/image-file-signature'
import { readRasterImageDimensions } from '../../../../../../shared/file-preview/raster-image-dimensions'
import {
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
    const copiesImages = owner.kind === 'local' && Boolean(owner.structuredSessionId)
    for (const entry of pending) {
      if (isAbandoned()) {
        return
      }
      if (!ownerStillCurrent()) {
        setNotice(nativeChatAttachmentOwnerChangedNotice())
        return
      }
      try {
        let path = entry.path
        if (!readBrowserAttachmentFile(path)) {
          const stat = await window.api.fs.stat({ filePath: path, access: userNamedFileAccess() })
          // Only a PNG or JPEG within the paste byte limit is read in full; any other file is checked and left where it is.
          if (
            copiesImages &&
            !stat.isDirectory &&
            stat.size <= CLIPBOARD_IMAGE_MAX_SOURCE_BYTES &&
            /\.(png|jpe?g)$/i.test(path) &&
            !isAgentSessionAttachmentStorePath(path)
          ) {
            path = await storedImagePath(path)
          }
        }
        readable.push(path === entry.path ? entry : { ...entry, path })
      } catch {
        // Skip unreadable paths, matching workspace composer drops.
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
      setNotice(nativeChatAttachmentUnreadableNotice())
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
  } catch {
    setNotice(nativeChatAttachmentUnreadableNotice())
  } finally {
    for (const { chipId } of pending) {
      chips.drop(chipId)
    }
  }
}

/** A local structured chat keeps its own copy of an attached PNG or JPEG, as it does of a pasted
 *  picture: the source (a screenshot tool's temporary cache) can be gone by Send. Any other file,
 *  or a failed copy, keeps the path it came with. */
async function storedImagePath(path: string): Promise<string> {
  try {
    const file = await window.api.fs.readFile({ filePath: path, access: userNamedFileAccess() })
    if (!file.isBinary) {
      return path
    }
    assertClipboardImageBase64LengthWithinLimit(file.content.length)
    const bytes = decodeBase64Bytes(file.content)
    assertClipboardImageByteLengthWithinLimit(bytes.byteLength)
    const kind = detectImageFileSignature(bytes)?.extension
    if (kind !== 'png' && kind !== 'jpg') {
      return path
    }
    const dimensions = readRasterImageDimensions(bytes)
    if (!dimensions) {
      return path
    }
    assertClipboardImageDimensionsWithinLimit(dimensions)
    // Main reads the clipboard when it cannot decode the bytes, so send only a picture that decodes.
    const decoded = await createImageBitmap(new Blob([bytes]))
    try {
      assertClipboardImageDimensionsWithinLimit(decoded)
    } finally {
      decoded.close()
    }
    const stored = await window.api.ui.saveClipboardImageAsTempFile({
      forNativeChatDraft: true,
      forStructuredChat: true,
      eventImageBytes: bytes
    })
    return stored ?? path
  } catch {
    return path
  }
}
