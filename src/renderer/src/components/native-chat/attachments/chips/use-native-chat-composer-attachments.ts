import { useNativeChatPaneLifetimeEffect } from '../../pane/ownership/native-chat-pane-lifetime'
import { currentDraftScope } from '../../drafts/native-chat-launch-draft-source'
import type {
  UseNativeChatComposerAttachmentsArgs,
  NativeChatComposerAttachments
} from './native-chat-composer-attachment-contract'

import { useCallback, useLayoutEffect, useMemo } from 'react'
import { nativeChatComposerTargetIsRemote } from '../../composer/submit/native-chat-composer-target'
import { nativeChatLocalAttachmentUnsupportedNotice } from '../intake/native-chat-attachment-notices'
import { captureNativeChatEditDraftDestination } from '../../drafts/native-chat-composer-draft-memory'
import { updateNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import { useNativeChatComposerPathAttach } from './use-native-chat-composer-path-attach'
import { useNativeChatResolvedPathAttachments } from '../intake/use-native-chat-resolved-path-attachments'
import type {
  NativeChatPendingAttachmentChips,
  NativeChatPendingAttachmentOptions
} from '../intake/native-chat-session-attachment-drop'
import {
  addNativeChatPendingAttachment,
  appendNativeChatAttachmentsAfterPending,
  clearNativeChatPendingAttachments,
  settleNativeChatPendingAttachment,
  settleNativeChatPendingAttachmentReferences,
  nativeChatPendingAttachmentSnapshot
} from './native-chat-pending-attachment-cache'
import { nativeChatPendingAttachmentScope } from './native-chat-pending-attachment-scopes'
import { useNativeChatComposerImageChips } from './use-native-chat-composer-image-chips'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import {
  insertImageReferences,
  nativeChatImageRowIds,
  removeImageWithReferences,
  settlePendingImageReferences,
  takePendingImageWithReferences
} from '../../composer/editor/native-chat-composer-image-references'
import {
  isAgentConvertibleImagePath,
  isAgentInlineImagePath
} from '../../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import { useNativeChatPastedTextAdmission } from '../../composer/editor/native-chat-pasted-text-state'

export function useNativeChatComposerAttachments({
  attachmentScopeKey,
  acceptsImages = true,
  imageReferences = false,
  allowWithoutTarget = false,
  caret,
  disabled,
  isComposing,
  resolveTarget,
  textareaRef,
  setCaret,
  setDraft,
  setNotice
}: UseNativeChatComposerAttachmentsArgs): NativeChatComposerAttachments {
  const destination = useMemo(
    () => captureNativeChatEditDraftDestination(attachmentScopeKey),
    [attachmentScopeKey]
  )
  const destinationScope = useCallback(
    (): string => destination?.scopeKey ?? attachmentScopeKey,
    [destination, attachmentScopeKey]
  )
  const { imageAttachments, setPreview, releasePreview, releaseAllPreviews } =
    useNativeChatComposerImageChips(attachmentScopeKey)
  const mountedRef = useMemo(
    () => ({ scopeKey: attachmentScopeKey, current: true, acceptsImages: true }),
    [attachmentScopeKey]
  )
  // Captured callbacks retain this scope's last committed capability after unmount.
  useLayoutEffect(() => {
    mountedRef.acceptsImages = acceptsImages
  }, [acceptsImages, mountedRef])
  useNativeChatPaneLifetimeEffect(
    useCallback(() => {
      mountedRef.current = true
      return () => {
        mountedRef.current = false
      }
    }, [mountedRef])
  )

  const nextAttachmentId = useCallback(() => createUuidV4(), [])
  const serverOwnedPendingIds = useMemo(() => new Set<string>(), [])

  // Only provenance-checked workspace paths may bypass the ban on client-local files crossing runtime targets.
  const attachmentTargetBlocked = useCallback(
    (targetOwned = false): boolean => {
      const target = resolveTarget()
      return (
        (!target && !allowWithoutTarget) ||
        Boolean(target && nativeChatComposerTargetIsRemote(target.ptyId) && !targetOwned)
      )
    },
    [allowWithoutTarget, resolveTarget]
  )

  const noteAttachmentTargetBlocked = useCallback(() => {
    setNotice(nativeChatLocalAttachmentUnsupportedNotice())
  }, [setNotice])

  // Uploads outlive conversation switches; target only this scope’s editor or stored draft.
  const scopeEditor = useCallback(
    (scopeKey = destinationScope()) =>
      mountedRef.current && scopeKey === currentDraftScope(attachmentScopeKey)
        ? textareaRef.current
        : null,
    [attachmentScopeKey, destinationScope, mountedRef, textareaRef]
  )
  useLayoutEffect(() => {
    if (disabled && !attachmentScopeKey.startsWith('queued-edit:')) {
      settlePendingImageReferences(destinationScope(), scopeEditor(), () =>
        clearNativeChatPendingAttachments(attachmentScopeKey, true)
      )
    }
  }, [attachmentScopeKey, destinationScope, disabled, scopeEditor])

  const appendImageAttachments = useCallback(
    (paths: { path: string; connectionId?: string | null }[]) => {
      const images = paths.map(({ path, connectionId }) => ({
        id: nextAttachmentId(),
        path,
        ...(connectionId ? { connectionId } : {})
      }))
      appendNativeChatAttachmentsAfterPending(attachmentScopeKey, images, { fromUser: true })
      if (!imageReferences) {
        return
      }
      // One that took an unavailable image's place keeps that image's id, and so its chips.
      const row = nativeChatImageRowIds(destinationScope())
      insertImageReferences(
        attachmentScopeKey,
        scopeEditor(),
        images.flatMap(({ id }) => (row.includes(id) ? [id] : []))
      )
    },
    [attachmentScopeKey, destinationScope, imageReferences, nextAttachmentId, scopeEditor]
  )

  const { attachResolvedPaths, disabledRef, flushPendingAttachments } =
    useNativeChatResolvedPathAttachments({
      acceptsImages,
      appendImageAttachments,
      attachmentTargetBlocked,
      caret,
      disabled,
      isComposing,
      mountedRef,
      noteAttachmentTargetBlocked,
      setCaret,
      setDraft,
      setNotice,
      textareaRef
    })
  useNativeChatComposerPathAttach(attachmentScopeKey, attachResolvedPaths, disabled)

  // Show pending chips immediately so slow saves/uploads do not look like lost pastes.
  const beginPendingImageAttachment = useCallback(
    (previewUrl?: string, pendingName?: string, serverOwned = false): string | null => {
      if (destination ? !destination.active : disabledRef.current) {
        return null
      }
      if (attachmentTargetBlocked(serverOwned)) {
        noteAttachmentTargetBlocked()
        return null
      }
      const id = nextAttachmentId()
      if (serverOwned) {
        serverOwnedPendingIds.add(id)
      }
      addNativeChatPendingAttachment(destinationScope(), {
        id,
        path: '',
        pending: true,
        ...(pendingName ? { pendingName } : {})
      })
      setPreview(id, previewUrl)
      // A dropped file's kind shows in its name; a clipboard paste is always an image.
      if (
        imageReferences &&
        acceptsImages &&
        (!pendingName ||
          isAgentInlineImagePath(pendingName) ||
          isAgentConvertibleImagePath(pendingName))
      ) {
        insertImageReferences(destinationScope(), scopeEditor(), [id])
      }
      return id
    },
    [
      acceptsImages,
      destination,
      destinationScope,
      attachmentTargetBlocked,
      disabledRef,
      imageReferences,
      nextAttachmentId,
      noteAttachmentTargetBlocked,
      scopeEditor,
      serverOwnedPendingIds,
      setPreview
    ]
  )

  const attachPendingReferences = useCallback(
    (
      references: { id: string; path: string }[],
      options?: NativeChatPendingAttachmentOptions,
      serverOwned = false
    ) => {
      // Chips reserved for files staged on the remote target settle as server-owned too.
      const owned = references.reduce(
        (any, { id }) => serverOwnedPendingIds.delete(id) || any,
        serverOwned
      )
      const scope = nativeChatPendingAttachmentScope(destinationScope(), references[0]?.id ?? '')
      return settlePendingImageReferences(scope, scopeEditor(scope), () =>
        settleNativeChatPendingAttachmentReferences(
          attachmentScopeKey,
          references,
          options?.insertReferences !== undefined
            ? (options.insertReferences ?? undefined)
            : mountedRef.current && !disabledRef.current && !isComposing()
              ? (paths) =>
                  // The paste re-checked the owner just before settling a server-owned image.
                  attachResolvedPaths(
                    paths,
                    null,
                    owned ? { ...options, targetOwnerIsCurrent: () => true } : options
                  )
              : undefined
        )
      )
    },
    [
      attachResolvedPaths,
      attachmentScopeKey,
      destinationScope,
      disabledRef,
      isComposing,
      mountedRef,
      scopeEditor,
      serverOwnedPendingIds
    ]
  )

  const resolvePendingImageAttachment = useCallback(
    (
      id: string,
      path: string,
      connectionId?: string | null,
      options?: NativeChatPendingAttachmentOptions
    ) => {
      const serverOwned = serverOwnedPendingIds.delete(id)
      const scope = nativeChatPendingAttachmentScope(destinationScope(), id)
      return mountedRef.acceptsImages
        ? settlePendingImageReferences(scope, scopeEditor(scope), () =>
            settleNativeChatPendingAttachment(scope, id, path, connectionId)
          )
        : attachPendingReferences([{ id, path }], options, serverOwned)
    },
    [attachPendingReferences, destinationScope, mountedRef, scopeEditor, serverOwnedPendingIds]
  )

  const revealPendingImageAttachment = useCallback(
    (id: string, previewUrl?: string) => {
      if (nativeChatPendingAttachmentSnapshot(destinationScope()).some((chip) => chip.id === id)) {
        setPreview(id, previewUrl)
      }
    },
    [destinationScope, setPreview]
  )

  // Unsaved pending-chip removal must not modify the draft, even from a replaced composer.
  const dropPendingImageAttachment = useCallback(
    (id: string): boolean => {
      releasePreview(id)
      serverOwnedPendingIds.delete(id)
      const scope = nativeChatPendingAttachmentScope(destinationScope(), id)
      return takePendingImageWithReferences(scope, scopeEditor(scope), id) !== undefined
    },
    [destinationScope, releasePreview, scopeEditor, serverOwnedPendingIds]
  )

  const pendingChips = useMemo(
    (): NativeChatPendingAttachmentChips => ({
      begin: beginPendingImageAttachment,
      resolve: resolvePendingImageAttachment,
      drop: dropPendingImageAttachment,
      // Use the caret while mounted; persist into the scope draft through IME composition and unmounts.
      attachReferences: attachPendingReferences
    }),
    [
      attachPendingReferences,
      beginPendingImageAttachment,
      dropPendingImageAttachment,
      resolvePendingImageAttachment
    ]
  )

  const pastedTextSaving = useNativeChatPastedTextAdmission(attachmentScopeKey) === 'saving'

  return {
    pendingChips,
    scopeEditor,
    imageAttachments,
    pastedTextSaving,
    attachResolvedPaths,
    clearImageAttachments: () => {
      releaseAllPreviews()
      clearNativeChatPendingAttachments(attachmentScopeKey)
      updateNativeChatComposerDraft(attachmentScopeKey, { images: [] }, 'immediate')
    },
    flushPendingAttachments,
    removeImageAttachment: (id) => {
      releasePreview(id)
      removeImageWithReferences(destinationScope(), scopeEditor(), id)
    },
    beginPendingImageAttachment,
    resolvePendingImageAttachment,
    revealPendingImageAttachment,
    dropPendingImageAttachment
  }
}
