import {
  readBrowserAttachmentFile,
  releaseBrowserAttachmentFiles
} from '@/lib/files/drop/browser-attachment-files'
import { basename } from '@/lib/path'
import { readRuntimeFileBytes } from '@/runtime/files/reads/runtime-paged-file-read'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import {
  addIntakeRefusals,
  type IntakeRefusalInput
} from '../uploads/native-chat-upload-refusal-copy'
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
    const refused: IntakeRefusalInput[] = []
    const unreadable: string[] = []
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
      let copyingImage = false
      try {
        const access = userNamedFileAccess()
        const checkLocalChatAttachment =
          preserveImage && isCommittedAgentSessionAttachmentPath(entry.path)
        const stats = browserFile
          ? {
              size: browserFile.size,
              isDirectory: false,
              mode: undefined,
              isLocalChatAttachment: undefined
            }
          : await window.api.fs.stat({
              filePath: entry.path,
              access,
              // Exports can look like store files; only the owning desktop can certify membership.
              ...(checkLocalChatAttachment ? { checkLocalChatAttachment: true } : {})
            })
        if (isAbandoned() || !ownerStillCurrent()) {
          break
        }
        if (stats.mode !== undefined && !stats.isDirectory && (stats.mode & 0o444) === 0) {
          refused.push({ kind: 'permission-denied', name: basename(entry.path) })
          unreadable.push(entry.path)
          chips.drop(entry.chipId)
          continue
        }
        if (owner.kind === 'runtime-session' && stats.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
          refused.push({ kind: 'over-limit', name: basename(entry.path) })
          chips.drop(entry.chipId)
          releaseBrowserAttachmentFiles([entry.path])
          continue
        }
        if (!preserveImage || stats.isLocalChatAttachment) {
          readable.push(entry)
          continue
        }
        copyingImage = true
        // Snapshot temporary clipboard files without converting their pixels.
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
      } catch (err) {
        if (isAbandoned() || !ownerStillCurrent()) {
          break
        }
        if (copyingImage) {
          failedImages.push(basename(entry.path))
        } else {
          const msg = err instanceof Error ? err.message : String(err ?? '')
          const kind = /\bENOENT\b|no such file/i.test(msg) ? 'missing' : 'permission-denied'
          refused.push({ kind, name: basename(entry.path) })
          unreadable.push(entry.path)
        }
        chips.drop(entry.chipId)
        releaseBrowserAttachmentFiles([entry.path])
      }
    }
    if (isAbandoned()) {
      return
    }
    if (!ownerStillCurrent()) {
      setNotice(nativeChatAttachmentOwnerChangedNotice())
      return
    }
    if (refused.length > 0 && draftScopeKey) {
      addIntakeRefusals(draftScopeKey, refused)
    }
    const failedNames = draftScopeKey
      ? failedImages
      : [...failedImages, ...unreadable.map(basename)]
    const publishFailureNotice = () => {
      if (!isAbandoned() && ownerStillCurrent()) {
        setNotice(nativeChatAttachFailedNotice(failedNames))
      }
    }
    if (readable.length === 0) {
      if (failedImages.length > 0) {
        publishFailureNotice()
      } else if (!draftScopeKey || refused.length === 0) {
        setNotice(nativeChatAttachmentUnreadableNotice())
      }
      return
    }
    if (failedImages.length > 0) {
      publishFailureNotice()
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
            if (failedNames.length > 0) {
              queueMicrotask(publishFailureNotice)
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
