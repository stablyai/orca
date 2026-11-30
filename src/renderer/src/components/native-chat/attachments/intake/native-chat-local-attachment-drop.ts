import {
  readBrowserAttachmentFile,
  releaseBrowserAttachmentFiles
} from '@/lib/files/drop/browser-attachment-files'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import {
  nativeChatAttachmentOwnerChangedNotice,
  nativeChatAttachmentUnreadableNotice
} from './native-chat-attachment-notices'
import type { NativeChatAttachmentOwner } from '../uploads/native-chat-attachment-owner'
import { stageNativeChatDraftFile } from '../../drafts/native-chat-draft-attachment-staging'
import { isAgentInlineImagePath } from '../../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import {
  hasNativeChatPendingAttachment,
  nativeChatPendingAttachmentScope
} from '../chips/native-chat-pending-attachment-scopes'
import { mapWithConcurrency } from '../../../../../../shared/concurrency/map-with-concurrency'
import type {
  NativeChatAttachmentFocusOptions,
  NativeChatResolvedPathOptions
} from '../uploads/native-chat-resolved-path-ownership'
import type {
  NativeChatPendingAttachmentChips,
  NativeChatReservedAttachment
} from './native-chat-session-attachment-drop'

export async function attachNativeChatLocalAttachmentPaths(args: {
  reserved: NativeChatReservedAttachment[]
  owner: NativeChatAttachmentOwner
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
    chips,
    options,
    claimedPaths,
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
      owner.kind === 'local' && !owner.stagingScope && owner.acceptsImages !== false
        ? owner.structuredSessionId
        : undefined
    const results = await mapWithConcurrency(pending, 4, async (entry) => {
      if (isAbandoned() || !ownerStillCurrent()) {
        return null
      }
      try {
        const info = readBrowserAttachmentFile(entry.path)
          ? undefined
          : await window.api.fs.stat({ filePath: entry.path, access: userNamedFileAccess() })
        if (localSessionId && isAgentInlineImagePath(entry.path)) {
          const { prepareNativeChatLocalImage } =
            await import('./native-chat-local-image-preparation')
          const preparedPath = await prepareNativeChatLocalImage(
            entry.path,
            localSessionId,
            () =>
              !isAbandoned() && ownerStillCurrent() && hasNativeChatPendingAttachment(entry.chipId),
            info
          )
          return { ...entry, preparedPath }
        }
        return { ...entry, preparedPath: undefined }
      } catch {
        // Skip unreadable paths, matching workspace composer drops.
        chips.drop(entry.chipId)
        return null
      }
    })
    const readable = results.filter((entry) => entry !== null)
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
            for (const { path, chipId, preparedPath } of readable) {
              const scope =
                owner.kind === 'local' && owner.stagingScope
                  ? nativeChatPendingAttachmentScope(owner.stagingScope, chipId)
                  : null
              const retained = isAgentInlineImagePath(path)
                ? chips.resolve(chipId, path, undefined, {
                    ...completion,
                    ...(preparedPath ? { preparedPath } : {})
                  })
                : chips.attachReferences([{ id: chipId, path }], completion)
              if (retained && scope) {
                retainedPaths.add(path)
                stageNativeChatDraftFile(scope, path)
              }
              attached = retained || attached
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
