import { useCallback, useLayoutEffect, useRef } from 'react'
import { toast } from 'sonner'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { imageReferenceToken } from '#shared/native-chat/attachments/native-chat-image-reference'
import { releaseBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import {
  chipScopes,
  pendingClipboardImages
} from '@/store/native-chat/attachments/native-chat-pending-attachment-scopes'
import {
  capturePaneAttachmentDestination,
  resolveNativeChatRuntimeSessionAttachmentOwner,
  resolveNativeChatStructuredDraftAttachmentOwner,
  type NativeChatAttachmentOwner
} from '@/store/native-chat/attachments/native-chat-attachment-owner'
import { nativeChatAttachmentOwnerUnchanged } from '../attachments/uploads/native-chat-resolved-path-ownership'
import {
  stageNativeChatDraftFile,
  startNativeChatStagedUploads
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { currentDraftScope } from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import {
  nativeChatDraftScopeSupportsStagedRemoteUploads,
  structuredAgentSessionIdOfDraftScope
} from '@/store/native-chat/drafts/native-chat-draft-scope'
import {
  nativeChatImagePasteFailedNotice,
  saveNativeChatPastedClipboardImage
} from './native-chat-clipboard-image-save'
import type { UseNativeChatComposerPasteArgs } from './native-chat-composer-paste-options'

// Normal chip removal consumes the following space. An appended notes chip can
// also have inserted a leading separator. Never undo edits made during the save.
function notesImageDrop(
  scope: string | undefined,
  id: string | null,
  before: ReturnType<typeof readNativeChatComposerDraft> | undefined,
  drop: () => void
): () => void {
  if (!scope || !id || !before || !/\S$/.test(before.text)) {
    return drop
  }
  const pending = readNativeChatComposerDraft(scope)
  if (pending.text !== `${before.text} ${imageReferenceToken(id)} `) {
    return drop
  }
  return () => {
    const unchanged = readNativeChatComposerDraft(scope) === pending
    drop()
    if (unchanged && readNativeChatComposerDraft(scope).text === `${before.text} `) {
      updateNativeChatComposerDraft(
        scope,
        { text: before.text, document: before.document },
        'immediate'
      )
    }
  }
}

function resolveImagePasteDestinationOwner(
  scope: string,
  mounted: boolean,
  scopedOwner?: () => NativeChatAttachmentOwner
): NativeChatAttachmentOwner | undefined {
  if (mounted && scopedOwner) {
    return scopedOwner()
  }
  const indexedOwner = resolveNativeChatStructuredDraftAttachmentOwner(scope)
  if (indexedOwner) {
    return indexedOwner
  }
  const owner = scopedOwner?.()
  return owner?.kind === 'runtime-session'
    ? resolveNativeChatRuntimeSessionAttachmentOwner({
        sessionId: owner.sessionId,
        runtimeEnvironmentId: owner.environmentId
      })
    : owner
}

function imagePasteDestinationCanUsePath(
  scope: string,
  owner: NativeChatAttachmentOwner,
  current: NativeChatAttachmentOwner | undefined
): boolean {
  if (owner.kind === 'local' && owner.stagingScope !== undefined) {
    // A first-session handoff keeps the draft's local files for the existing upload-on-send path.
    return (
      (scope === owner.stagingScope &&
        current?.kind === 'local' &&
        current.stagingScope === owner.stagingScope) ||
      (structuredAgentSessionIdOfDraftScope(scope) !== null &&
        (!current || current.kind === 'local' || current.kind === 'runtime-session'))
    )
  }
  return current !== undefined && nativeChatAttachmentOwnerUnchanged(owner, current)
}

type ClipboardImagePasteOptions = Pick<
  UseNativeChatComposerPasteArgs,
  | 'acceptsImages'
  | 'attachmentScopeKey'
  | 'disabled'
  | 'resolveAttachmentOwner'
  | 'resolvePendingImageAttachment'
  | 'setNotice'
> & {
  canComplete: () => boolean
  canPaste: () => boolean
  dropImagePaste: (id: string | null) => void
}

export function useNativeChatClipboardImagePaste({
  acceptsImages = true,
  attachmentScopeKey,
  disabled,
  resolveAttachmentOwner,
  resolvePendingImageAttachment,
  setNotice,
  canComplete,
  canPaste,
  dropImagePaste
}: ClipboardImagePasteOptions) {
  const composerRef = useRef({
    attachmentScopeKey,
    resolveAttachmentOwner,
    resolvePendingImageAttachment,
    setNotice,
    mounted: false,
    disabled
  })
  useLayoutEffect(() => {
    const composer = {
      attachmentScopeKey,
      resolveAttachmentOwner,
      resolvePendingImageAttachment,
      setNotice,
      mounted: true,
      disabled
    }
    composerRef.current = composer
    return () => {
      composer.mounted = false
    }
  }, [
    attachmentScopeKey,
    disabled,
    resolveAttachmentOwner,
    resolvePendingImageAttachment,
    setNotice
  ])

  // Return whether the original editor still owns the caret after settlement. A drawn notes image
  // (`png`) settles only in that editor, so for it the result is also whether it was attached.
  return useCallback(
    async (
      owner: NativeChatAttachmentOwner,
      pendingId: string | null,
      besideText: boolean,
      ready?: () => void,
      eventImage?: Blob,
      {
        png,
        fileName,
        before,
        paneDestination = capturePaneAttachmentDestination(attachmentScopeKey)
      }: {
        png?: Uint8Array
        /** The name a drawn image is saved under. */
        fileName?: string
        before?: ReturnType<typeof readNativeChatComposerDraft>
        /** Images of one paste share a capture, so all of them follow a pane that moves meanwhile. */
        paneDestination?: ReturnType<typeof capturePaneAttachmentDestination>
      } = {}
    ): Promise<boolean> => {
      const drop = notesImageDrop(attachmentScopeKey, pendingId, before, () =>
        dropImagePaste(pendingId)
      )
      const stageLocally =
        acceptsImages &&
        owner.kind === 'runtime-session' &&
        attachmentScopeKey !== undefined &&
        nativeChatDraftScopeSupportsStagedRemoteUploads(currentDraftScope(attachmentScopeKey))
      const saved = await saveNativeChatPastedClipboardImage(owner, {
        besideText,
        ready,
        eventImage,
        stageLocally,
        // A notes image's failure is reported by its viewer alone.
        canNotify: () =>
          !png &&
          canComplete() &&
          (!pendingId || pendingClipboardImages.get(pendingId) !== 'removed'),
        setNotice,
        ...(png ? { png, ...(fileName ? { fileName } : {}) } : {})
      })
      if (saved.status !== 'saved') {
        drop()
        return false
      }

      const indexedScope = pendingId ? chipScopes.get(pendingId) : undefined
      const scope = indexedScope === undefined ? undefined : currentDraftScope(indexedScope)
      const composer = composerRef.current
      const composerScope =
        composer.attachmentScopeKey === undefined
          ? undefined
          : currentDraftScope(composer.attachmentScopeKey)
      const composerVisible = composer.mounted && !composer.disabled
      const staged = owner.kind === 'local' && owner.stagingScope !== undefined
      let reason = 'destination-lost'
      if (pendingId && pendingClipboardImages.get(pendingId) === 'removed') {
        reason = 'removed'
      } else if (pendingId && scope !== undefined) {
        const scopedOwner = composerScope === scope ? composer.resolveAttachmentOwner : undefined
        const currentOwner = paneDestination
          ? paneDestination(scope)
          : resolveImagePasteDestinationOwner(scope, composer.mounted, scopedOwner)
        if (!imagePasteDestinationCanUsePath(scope, owner, currentOwner)) {
          reason = 'owner-changed'
        } else {
          const editInPlace = composerVisible && composerScope === scope && canPaste()
          // A drawn notes image is one piece with its notes: with its message box gone, the image
          // is dropped rather than kept without them, and the notes stay in their viewer.
          if (png && !editInPlace) {
            reason = 'notes-image-destination-lost'
          } else {
            const settle = editInPlace
              ? composer.resolvePendingImageAttachment
              : resolvePendingImageAttachment
            if (
              settle(pendingId, saved.tempPath, null, {
                staged: staged || stageLocally,
                ...(editInPlace ? {} : { insertReferences: null })
              })
            ) {
              pendingClipboardImages.delete(pendingId)
              if (staged || stageLocally) {
                stageNativeChatDraftFile(scope, saved.tempPath)
                if (stageLocally && owner.kind === 'runtime-session') {
                  void startNativeChatStagedUploads(scope, owner, [saved.tempPath])
                }
              }
              return editInPlace
            }
          }
        }
      }

      drop()
      releaseBrowserAttachmentFiles([saved.tempPath])
      console.warn('[native-chat] saved image paste dropped', reason)
      // The notes viewer reports its own failure; a paste notice would name the wrong action.
      if (reason !== 'removed' && !png) {
        const notice = nativeChatImagePasteFailedNotice()
        const noticeScope =
          scope ??
          (attachmentScopeKey === undefined ? undefined : currentDraftScope(attachmentScopeKey))
        if (composerVisible && composerScope === noticeScope) {
          composer.setNotice(notice)
        } else {
          toast.error(notice)
        }
      }
      return false
    },
    [
      acceptsImages,
      attachmentScopeKey,
      canComplete,
      canPaste,
      dropImagePaste,
      resolvePendingImageAttachment,
      setNotice
    ]
  )
}
