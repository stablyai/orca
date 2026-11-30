import { useCallback } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import { translate } from '../../../../i18n/mobile-i18n'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import {
  MobileFileTooLargeError,
  MobileUploadCancelledError,
  type PickedMobileFile
} from '../../../../platform/media-picking/media-picker-contract'
import { uploadMobileTerminalFile } from '../../../../files/attachments/mobile-terminal-file-upload'
import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  type MobileNativeChatDraftDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import type { PendingNativeChatImage } from './mobile-native-chat-image-attachment'

type UploadedNativeChatImage = Omit<PendingNativeChatImage, 'id'>

/** Files of any type and size for a terminal-backed chat: each streams up as a chip with progress and rides the next send as a path. */
export function useMobileNativeChatStreamedFileUpload(args: {
  client: RpcClient | null
  activeHandleRef: { readonly current: string | null }
  getActiveWorktreeConnectionId: () => Promise<string | null>
  connState: ConnectionState
  connStateRef: { readonly current: ConnectionState }
  scopeKey: string | null
  structuredNativeChat: boolean
  showToast: (message: string, durationMs?: number) => void
  onImagesUploaded: (
    scope: MobileNativeChatDraftDestination,
    images: UploadedNativeChatImage[]
  ) => void
  onUploadStart?: () => void
  onError?: () => void
  /** Shared with the image path so one spinner covers both. */
  attachingCount: { current: number }
  setIsAttaching: (attaching: boolean) => void
}): (files: AsyncIterable<PickedMobileFile> | readonly PickedMobileFile[]) => Promise<void> {
  const {
    activeHandleRef,
    client,
    connState,
    connStateRef,
    getActiveWorktreeConnectionId,
    onUploadStart,
    onError,
    onImagesUploaded,
    scopeKey,
    showToast,
    structuredNativeChat,
    attachingCount,
    setIsAttaching
  } = args
  return useCallback(
    async (
      source: AsyncIterable<PickedMobileFile> | readonly PickedMobileFile[]
    ): Promise<void> => {
      const staged = Array.isArray(source) ? [...source] : []
      const scope = scopeKey
      if (
        !client ||
        !scope ||
        connState !== 'connected' ||
        (!activeHandleRef.current && !structuredNativeChat)
      ) {
        staged.forEach((file) => file.dispose?.())
        return
      }
      const destination = mobileNativeChatDraftDestination(scope)
      updateMobileNativeChatDraftInputs(destination, (inputs) => ({
        ...inputs,
        pending: (inputs.pending ?? 0) + 1
      }))
      const uploaded: UploadedNativeChatImage[] = []
      let failure: unknown = null
      let started = false
      try {
        const connectionId = await getActiveWorktreeConnectionId()
        for await (const file of source) {
          if (!destination.active) {
            file.dispose?.()
            break
          }
          if (!started) {
            started = true
            attachingCount.current += 1
            setIsAttaching(true)
            onUploadStart?.()
          }
          const uploadId = createUuidV4()
          // A removed chip must stay removed, so progress only updates a chip that is still there.
          const setUpload = (sentBytes: number | null, add = false): void =>
            updateMobileNativeChatDraftInputs(destination, (inputs) => {
              const { [uploadId]: current, ...rest } = inputs.uploads ?? {}
              if (sentBytes === null || (!add && current === undefined)) {
                return { ...inputs, uploads: rest }
              }
              const upload = { name: file.name, mime: file.mime, byteLength: file.byteLength }
              return { ...inputs, uploads: { ...rest, [uploadId]: { ...upload, sentBytes } } }
            })
          setUpload(0, true)
          try {
            const path = await uploadMobileTerminalFile(client, file, {
              connectionId,
              onProgress: (sentBytes) => setUpload(sentBytes),
              shouldCancel: () =>
                !destination.active ||
                readMobileNativeChatDraftInputs(destination.scope).uploads?.[uploadId] === undefined
            })
            // The clipboard route cannot stop mid-transfer, so a chip removed meanwhile must not reappear.
            if (
              readMobileNativeChatDraftInputs(destination.scope).uploads?.[uploadId] !== undefined
            ) {
              uploaded.push({ path, previewUri: path })
            }
          } catch (error) {
            // A removed chip skips just that file; any other failure stops the batch.
            if (!(error instanceof MobileUploadCancelledError)) {
              throw error
            }
          } finally {
            setUpload(null)
            file.dispose?.()
          }
        }
      } catch (error) {
        failure = error
      } finally {
        staged.forEach((file) => file.dispose?.())
        if (started) {
          attachingCount.current -= 1
          if (attachingCount.current === 0) {
            setIsAttaching(false)
          }
        }
      }
      if (uploaded.length > 0) {
        onImagesUploaded(destination, uploaded)
      }
      updateMobileNativeChatDraftInputs(destination, (inputs) => ({
        ...inputs,
        pending: Math.max(0, (inputs.pending ?? 0) - 1)
      }))
      if (failure !== null && destination.active) {
        onError?.()
        showToast(
          failure instanceof MobileFileTooLargeError
            ? failure.message
            : connStateRef.current !== 'connected'
              ? translate('chat.useImageUpload.disconnected', 'Attach failed (disconnected)')
              : translate('chat.useImageUpload.attachFailed', 'Attach failed'),
          1500
        )
      }
    },
    [
      activeHandleRef,
      attachingCount,
      client,
      connState,
      connStateRef,
      getActiveWorktreeConnectionId,
      onError,
      onUploadStart,
      onImagesUploaded,
      scopeKey,
      setIsAttaching,
      showToast,
      structuredNativeChat
    ]
  )
}
