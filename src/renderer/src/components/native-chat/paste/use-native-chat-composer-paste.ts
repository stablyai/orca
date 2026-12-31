import { useNativeChatPasteDestination } from './native-chat-paste-destination'
import { useCallback } from 'react'
import { useNativeChatClipboardImagePaste } from './use-native-chat-clipboard-image-paste'
import { useNativeChatPasteLifetime } from './use-native-chat-paste-lifetime'
import { assertClipboardTextWithinLimit } from '#shared/clipboard/clipboard-text'
import { setNativeChatPasteFailure } from '../composer/controls/native-chat-composer-notice'
import { NATIVE_CHAT_CONTEXT_PASTE_MAX_BYTES } from './native-chat-context-paste-limit'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { holdBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import {
  clipboardEventCopiedFilePaths,
  clipboardEventPasteContent,
  clipboardPasteHasImage,
  readClipboardPasteText,
  selectClipboardImagePaste,
  type ClipboardEventLike
} from './native-chat-clipboard-payload'
import { clipboardEventImageFile } from '#shared/native-chat/input/composer/native-chat-clipboard-event'
import {
  nativeChatLocalAttachmentUnsupportedNotice,
  nativeChatWorktreeNotReadyNotice
} from '../attachments/intake/native-chat-attachment-notices'

import { ownerAcceptsClipboardImage } from './native-chat-clipboard-image-save'
import { nativeChatDraftScopeSupportsStagedRemoteUploads } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { currentDraftScope } from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { NativeChatAttachmentOwner } from '@/store/native-chat/attachments/native-chat-attachment-owner'

import type { UseNativeChatComposerPasteArgs } from './native-chat-composer-paste-options'

function runtimeHostKnownToLackAttachments(owner: NativeChatAttachmentOwner): boolean {
  if (owner.kind !== 'runtime-session') {
    return false
  }
  const snapshot = readRuntimeHostStatusEntry(owner.environmentId)?.snapshot
  if (
    !snapshot ||
    snapshot.retired ||
    snapshot.verification !== 'verified' ||
    snapshot.transport !== 'ready' ||
    snapshot.pairingRevision !== owner.pairingRevision ||
    !snapshot.status
  ) {
    return false
  }
  return !snapshot.status.capabilities?.includes(AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY)
}

export function useNativeChatComposerPaste({
  targetKey,
  attachmentScopeKey,
  acceptsImages = true,
  disabled,
  caret,
  resolveAttachmentOwner,
  attachCopiedFiles,
  captureCopiedFiles,
  captureExternalPaths,
  beginPendingImageAttachment,
  resolvePendingImageAttachment,
  revealPendingImageAttachment,
  dropPendingImageAttachment,
  insertTypedText,
  setCaret,
  setNotice
}: UseNativeChatComposerPasteArgs) {
  const {
    lifetime,
    startImageChip,
    startClipboardImageChip,
    startClipboardCandidateChips,
    dropImagePaste
  } = useNativeChatPasteLifetime({
    targetKey,
    attachmentScopeKey,
    beginPendingImageAttachment,
    revealPendingImageAttachment,
    dropPendingImageAttachment
  })
  const { canPaste, canComplete, insertCapturedText, showPasteUnavailable } =
    useNativeChatPasteDestination(
      attachmentScopeKey,
      lifetime,
      disabled,
      insertTypedText,
      setNotice
    )

  const saveClipboardImage = useNativeChatClipboardImagePaste({
    acceptsImages,
    attachmentScopeKey,
    disabled,
    resolveAttachmentOwner,
    resolvePendingImageAttachment,
    setNotice,
    canComplete,
    canPaste,
    dropImagePaste
  })

  const handlePaste = useCallback(
    (event: ClipboardEventLike) => {
      // Pane capture claims image pastes first; bubble handlers must not attach them twice.
      if (event.defaultPrevented) {
        return
      }
      // Copied files attach themselves, never a picture or label pasted beside them.
      const copiedFilePaths = clipboardEventCopiedFilePaths(event)
      const copiesFiles = copiedFilePaths.length > 0
      const { images, text } = copiesFiles
        ? { images: null, text: '' }
        : clipboardEventPasteContent(event, isWebClientLocation())
      if (!copiesFiles && !images && !text) {
        return
      }
      event.preventDefault()
      if (!canPaste()) {
        showPasteUnavailable()
        return
      }
      setNotice(null)
      const macOwner =
        copiesFiles && isMacPlatform() && clipboardEventImageFile(event)
          ? resolveAttachmentOwner()
          : null
      // Finder events may hide file names; reserve chips before native clipboard reads so all outcomes settle the same operations across removals/unmounts.
      if (macOwner && ownerAcceptsClipboardImage(macOwner)) {
        const chips = startClipboardCandidateChips(macOwner, copiedFilePaths)
        const [primary, ...extras] = chips.reserved
        if (!primary) {
          return
        }
        const continueFiles = captureCopiedFiles({ focus: false })
        void readClipboardPasteText(NATIVE_CHAT_CONTEXT_PASTE_MAX_BYTES, {
          eventFilePaths: copiedFilePaths
        }).then(
          (read) => {
            if (read.copiedFilePaths.length > 0) {
              void continueFiles(chips.transfer())
              return
            }
            extras.forEach(({ chipId }) => dropImagePaste(chipId))
            if (read.text && canPaste()) {
              insertTypedText(read.text)
            }
            if (read.text && runtimeHostKnownToLackAttachments(macOwner)) {
              dropImagePaste(primary.chipId)
              return
            }
            chips.reveal()
            void saveClipboardImage(macOwner, primary.chipId, read.text !== '')
          },
          (error) => {
            chips.reserved.forEach(({ chipId }) => dropImagePaste(chipId))
            if (canPaste()) {
              setNativeChatPasteFailure(setNotice, error)
            }
          }
        )
        return
      }
      if (copiesFiles) {
        attachCopiedFiles(copiedFilePaths, { focus: false })
        return
      }
      if (text) {
        try {
          assertClipboardTextWithinLimit(text, { maxBytes: NATIVE_CHAT_CONTEXT_PASTE_MAX_BYTES })
          if (!insertTypedText(text)) {
            showPasteUnavailable()
          }
        } catch (error) {
          setNativeChatPasteFailure(setNotice, error)
        }
      }
      if (!images) {
        return
      }
      const owner = resolveAttachmentOwner()
      const paste = selectClipboardImagePaste(owner, images)
      if (paste.kind === 'notice') {
        setNotice(paste.notice)
        return
      }
      if (paste.kind === 'files') {
        attachCopiedFiles(holdBrowserAttachmentFiles(paste.files), { focus: false })
        return
      }
      // Rich-text copies often carry an image rendition; a refusal notice beside pasted text reads as a
      // failed paste. A chat that is not ready yet says so, since that image may be the one meant.
      if (
        text &&
        (!ownerAcceptsClipboardImage(owner) || runtimeHostKnownToLackAttachments(owner))
      ) {
        return
      }
      let restoreCaret = !text
      const stagedRemote =
        acceptsImages &&
        owner.kind === 'runtime-session' &&
        attachmentScopeKey !== undefined &&
        nativeChatDraftScopeSupportsStagedRemoteUploads(currentDraftScope(attachmentScopeKey))
      // Wait for server acceptance before minting a preview; the operation is visible from the start.
      const awaitServer = Boolean(text) && owner.kind === 'runtime-session' && !stagedRemote
      const finishImage = (imageFile: File, pendingId: string, reveal: (() => void) | undefined) =>
        saveClipboardImage(
          owner,
          pendingId,
          Boolean(text),
          awaitServer ? reveal : undefined,
          imageFile
        ).then((settled) => {
          if (settled && restoreCaret && canPaste()) {
            restoreCaret = false
            setCaret(caret)
          }
        })
      if (Array.isArray(paste.images)) {
        const pending = paste.images.map((imageFile) => ({
          imageFile,
          chip: startImageChip(owner, imageFile, {
            deferPreview: awaitServer,
            canShow: () => ownerAcceptsClipboardImage(owner) && canPaste()
          })
        }))
        // Serialize remote clipboard uploads so multi-image pastes stay below the host concurrency cap.
        void (async () => {
          for (const { imageFile, chip } of pending) {
            await finishImage(imageFile, chip.id, chip.reveal)
          }
        })()
      } else {
        const { id: pendingId, reveal } = startImageChip(owner, paste.images, {
          deferPreview: awaitServer,
          canShow: () => ownerAcceptsClipboardImage(owner) && canPaste()
        })
        void finishImage(paste.images, pendingId, reveal)
      }
    },
    [
      acceptsImages,
      attachmentScopeKey,
      attachCopiedFiles,
      canPaste,
      captureCopiedFiles,
      caret,
      dropImagePaste,
      insertTypedText,
      showPasteUnavailable,
      resolveAttachmentOwner,
      startImageChip,
      startClipboardCandidateChips,
      saveClipboardImage,
      setCaret,
      setNotice
    ]
  )

  const pasteFromClipboard = useCallback(() => {
    if (!canPaste()) {
      showPasteUnavailable()
      return
    }
    setNotice(null)
    const attachFiles = captureExternalPaths?.()
    const gesture = attachFiles?.insertion
    const owner = resolveAttachmentOwner()
    void (async () => {
      // Desktop answers from the same snapshot; a browser read can prompt, so web probes beside text only after typing it.
      // A chat that is not ready yet probes too, so an image beside text is reported rather than lost.
      const probeBesideText =
        (ownerAcceptsClipboardImage(owner) || owner.kind === 'not-ready') && !isWebClientLocation()
      const read = await readClipboardPasteText(NATIVE_CHAT_CONTEXT_PASTE_MAX_BYTES, {
        imageProbe: probeBesideText ? 'always' : 'without-text'
      }).catch((error) => {
        if (canPaste()) {
          setNativeChatPasteFailure(setNotice, error)
        }
        return null
      })
      if (read && read.copiedFilePaths.length > 0) {
        if (canComplete()) {
          if (attachFiles) {
            await attachFiles(read.copiedFilePaths)
          } else {
            attachCopiedFiles(read.copiedFilePaths, { focus: false })
          }
        }
        return
      }
      // Text belongs to the editor even when the attachment host is unavailable.
      const besideText = gesture?.besideText ?? ((insert: () => void) => insert())
      besideText(() => insertCapturedText(read?.text ?? ''))
      if (!ownerAcceptsClipboardImage(owner)) {
        if (read?.hasImage && canPaste()) {
          setNotice(
            owner.kind === 'remote'
              ? nativeChatLocalAttachmentUnsupportedNotice()
              : (owner.notice ?? nativeChatWorktreeNotReadyNotice())
          )
        }
        return
      }
      const hasImage = await clipboardPasteHasImage(read, (error) => {
        if (canPaste()) {
          setNativeChatPasteFailure(setNotice, error)
        }
      })
      if (!hasImage) {
        return
      }
      if (!canComplete()) {
        return
      }
      if (read?.text && runtimeHostKnownToLackAttachments(owner)) {
        return
      }
      // Ownership starts before saving; a thumbnail only supplies its preview.
      const { id: pendingId, reveal } = startClipboardImageChip(owner, undefined, gesture)
      gesture?.dispose()
      reveal()
      await saveClipboardImage(owner, pendingId, Boolean(read?.text))
    })().finally(() => gesture?.dispose())
  }, [
    attachCopiedFiles,
    captureExternalPaths,
    insertCapturedText,
    canComplete,
    canPaste,
    startClipboardImageChip,
    saveClipboardImage,
    showPasteUnavailable,
    resolveAttachmentOwner,
    setNotice
  ])

  return { handlePaste, pasteFromClipboard, startImageChip, saveClipboardImage, canPaste }
}
