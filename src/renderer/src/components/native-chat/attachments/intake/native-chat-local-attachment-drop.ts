import {
  readBrowserAttachmentFile,
  releaseBrowserAttachmentFiles
} from '@/lib/files/drop/browser-attachment-files'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../../../shared/agent-session/agent-session-attachments'
import {
  nativeChatAttachmentOwnerChangedNotice,
  nativeChatAttachmentUnreadableNotice
} from './native-chat-attachment-notices'
import type { NativeChatAttachmentOwner } from '../uploads/native-chat-attachment-owner'
import { stageNativeChatDraftFile } from '../../drafts/native-chat-draft-attachment-staging'
import { readNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import { submissions } from '../../drafts/native-chat-composer-draft-memory'
import { isAgentInlineImagePath } from '../../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import { nativeChatPendingAttachmentScope } from '../chips/native-chat-pending-attachment-scopes'
import type {
  NativeChatAttachmentFocusOptions,
  NativeChatResolvedPathOptions
} from '../uploads/native-chat-resolved-path-ownership'
import type {
  NativeChatPendingAttachmentChips,
  NativeChatReservedAttachment
} from './native-chat-session-attachment-drop'

export function nativeChatDroppedImageCurrent(
  scopeKey: string,
  chipId: string,
  path: string
): boolean {
  const scope = nativeChatPendingAttachmentScope(scopeKey, chipId)
  const ownsImage = (image: { id: string; path: string }) =>
    image.id === chipId && image.path === path
  for (const submission of submissions.get(scope) ?? []) {
    if (submission.draft?.images?.some(ownsImage)) {
      return false
    }
  }
  return readNativeChatComposerDraft(scope).images?.some(ownsImage) ?? false
}

export async function attachNativeChatLocalAttachmentPaths(args: {
  reserved: NativeChatReservedAttachment[]
  owner: NativeChatAttachmentOwner
  chips: NativeChatPendingAttachmentChips
  options?: NativeChatAttachmentFocusOptions
  claimedPaths: Set<string>
  filesByPath?: ReadonlyMap<string, File>
  isAttachmentCurrent?: (chipId: string, path: string) => boolean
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
    chips,
    options,
    claimedPaths,
    filesByPath,
    isAttachmentCurrent,
    isAbandoned,
    ownerStillCurrent,
    attachResolvedPaths,
    setNotice
  } = args
  const pending = [...reserved]
  try {
    if (pending.length === 0) {
      return
    }
    const localSessionId =
      owner.kind === 'local' && !owner.stagingScope && owner.preparesImages === true
        ? owner.structuredSessionId
        : undefined
    const readable: typeof pending = []
    for (const entry of pending) {
      if (isAbandoned()) {
        return
      }
      if (!ownerStillCurrent()) {
        setNotice(nativeChatAttachmentOwnerChangedNotice())
        return
      }
      try {
        const held = readBrowserAttachmentFile(entry.path)
        if (!held) {
          await window.api.fs.stat({ filePath: entry.path, access: userNamedFileAccess() })
        }
        readable.push(entry)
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
            let fitOne: { path: string; chipId: string; file: File } | undefined
            for (const { path, chipId } of readable) {
              const scope =
                owner.kind === 'local' && owner.stagingScope
                  ? nativeChatPendingAttachmentScope(owner.stagingScope, chipId)
                  : null
              const image = isAgentInlineImagePath(path)
              const retained = image
                ? chips.resolve(chipId, path, undefined, completion)
                : chips.attachReferences([{ id: chipId, path }], completion)
              if (retained && scope) {
                retainedPaths.add(path)
                stageNativeChatDraftFile(scope, path)
              }
              if (retained && image && localSessionId && isAttachmentCurrent && !fitOne) {
                const file = readBrowserAttachmentFile(path) ?? filesByPath?.get(path)
                if (file && file.size > 0 && file.size <= AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
                  fitOne = { path, chipId, file }
                }
              }
              attached = retained || attached
            }
            if (fitOne && localSessionId && isAttachmentCurrent) {
              offerDroppedImageFit(
                fitOne,
                localSessionId,
                (id, path) => !isAbandoned() && ownerStillCurrent() && isAttachmentCurrent(id, path)
              )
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

function offerDroppedImageFit(
  { path, chipId, file }: { path: string; chipId: string; file: File },
  sessionId: string,
  isAttachmentCurrent: (chipId: string, path: string) => boolean
): void {
  // The original is already attached. Further images use the existing host path.
  void import('./native-chat-local-image-preparation')
    .then(({ prepareNativeChatLocalImage }) =>
      prepareNativeChatLocalImage(path, sessionId, () => isAttachmentCurrent(chipId, path), file)
    )
    .catch(() => {})
}
