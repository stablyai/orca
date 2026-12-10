import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { CLIPBOARD_IMAGE_TOO_LARGE_ERROR } from '../../../../src/shared/clipboard/clipboard-image'
import { translate } from '../../i18n/mobile-i18n'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { useMediaPicker } from '../../platform/media-picking/media-picker'
import {
  ImageLibraryPermissionError,
  MobileFileTooLargeError,
  MobileUploadCancelledError,
  type MobileImageSource
} from '../../platform/media-picking/media-picker-contract'
import {
  attachMobileFilesToTerminal,
  attachMobileGalleryToTerminal,
  attachMobileImageToTerminal,
  PartialMobileImageAttachmentError
} from './mobile-image-attachment'
import { fitMobileAgentImage } from './mobile-agent-image-fit'

type CurrentRef<T> = {
  readonly current: T
}

type ShowToast = (message: string, durationMs?: number) => void

type UseMobileImageAttachmentArgs = {
  readonly agent?: string | null
  readonly client: RpcClient | null
  readonly activeHandle: string | null
  readonly activeHandleRef: CurrentRef<string | null>
  readonly activeTabId: string | null
  readonly activeTabIdRef: CurrentRef<string | null>
  readonly canSend: boolean
  readonly connState: ConnectionState
  readonly deviceTokenRef: CurrentRef<string | null>
  readonly getActiveWorktreeConnectionId: () => Promise<string | null>
  readonly showToast: ShowToast
  readonly onUploadStart: () => void
  readonly onError: () => void
  readonly beforeTerminalSend?: (terminal: string) => Promise<boolean>
}

type MobileImageAttachment = {
  readonly attachImage: (
    source: MobileImageSource | 'gallery',
    beforePick?: () => void
  ) => Promise<void>
  // Stops the running upload between chunks; the host drops the partial file.
  readonly cancelAttach: () => void
  readonly cancelPendingInlineAttachment: () => void
  readonly isAttachmentBusy: boolean
  // Show upload progress after picker completion so the host transfer cannot look like a no-op.
  readonly isAttaching: boolean
}

type AttachmentAttempt = { cancelFrame: (() => void) | null }

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatAttachedCountSummary(attachedCount: number): string {
  const names =
    attachedCount === 1
      ? translate('session.queuedMessageCardRow.images_one', '{{count}} image', {
          count: attachedCount
        })
      : translate('session.queuedMessageCardRow.images_other', '{{count}} images', {
          count: attachedCount
        })
  return translate('chat.receipt.attachedFiles', 'Attached: {{names}}', { names })
}

export function useMobileImageAttachment({
  client,
  agent,
  activeHandle,
  activeHandleRef,
  activeTabId,
  activeTabIdRef,
  canSend,
  connState,
  deviceTokenRef,
  getActiveWorktreeConnectionId,
  showToast,
  onUploadStart,
  onError,
  beforeTerminalSend
}: UseMobileImageAttachmentArgs): MobileImageAttachment {
  const [phase, setPhase] = useState<'picking' | 'uploading' | null>(null)
  const inFlight = useRef<AttachmentAttempt | null>(null)
  const scope = useRef(0)
  const cancelRequested = useRef(false)
  const cancelAttach = useCallback(() => {
    cancelRequested.current = true
  }, [])
  const finish = useCallback((attempt: AttachmentAttempt) => {
    if (inFlight.current === attempt) {
      inFlight.current = null
      attempt.cancelFrame?.()
      setPhase(null)
    }
  }, [])
  const cancelPendingInlineAttachment = useCallback(() => {
    const pending = inFlight.current
    if (pending?.cancelFrame) {
      finish(pending)
    }
  }, [finish])
  useLayoutEffect(
    () => () => {
      scope.current += 1
      cancelPendingInlineAttachment()
    },
    [activeHandle, activeTabId, client, cancelPendingInlineAttachment]
  )
  const picker = useMediaPicker()
  const attachImage = useCallback(
    async (source: MobileImageSource | 'gallery', beforePick?: () => void): Promise<void> => {
      const origin = scope.current
      const isCurrent = () =>
        scope.current === origin &&
        activeHandleRef.current === activeHandle &&
        activeTabIdRef.current === activeTabId
      if (inFlight.current || !client || !activeHandle || !canSend || !isCurrent()) {
        return
      }
      const attempt: AttachmentAttempt = { cancelFrame: null }
      inFlight.current = attempt
      cancelRequested.current = false
      setPhase('picking')
      try {
        if (beforePick) {
          beforePick()
          // Let the inline dock leave the tree and return focus before the shell opens a chooser.
          await new Promise<void>((resolve) => {
            const frame = requestAnimationFrame(() => resolve())
            attempt.cancelFrame = () => {
              cancelAnimationFrame(frame)
              resolve()
            }
          })
          attempt.cancelFrame = null
          if (inFlight.current !== attempt || !isCurrent()) {
            return
          }
        }
        let uploadAnnounced = false
        const common = {
          client,
          agent,
          terminal: activeHandle,
          deviceToken: deviceTokenRef.current,
          getConnectionId: getActiveWorktreeConnectionId,
          // Files and gallery picks start one upload per item; the host is told once.
          onUploadStart: () => {
            setPhase('uploading')
            if (!uploadAnnounced) {
              uploadAnnounced = true
              onUploadStart()
            }
          },
          fitImage: fitMobileAgentImage,
          beforeTerminalSend,
          shouldCancel: () => cancelRequested.current,
          isCurrent
        }
        if (source === 'files') {
          await attachMobileFilesToTerminal({ ...common, pickFiles: picker.pickFiles })
        } else if (source === 'gallery') {
          await attachMobileGalleryToTerminal({ ...common, pickGallery: picker.pickGallery })
        } else {
          await attachMobileImageToTerminal(source, { ...common, pickImages: picker.pickImages })
        }
      } catch (error) {
        if (!isCurrent() || error instanceof MobileUploadCancelledError) {
          return
        }
        onError()
        const attachedCount =
          error instanceof PartialMobileImageAttachmentError ? error.attachedCount : 0
        const rootError = error instanceof PartialMobileImageAttachmentError ? error.cause : error
        const reason =
          connState !== 'connected'
            ? translate('session.useImageAttachment.disconnected', 'Attach failed (disconnected)')
            : rootError instanceof ImageLibraryPermissionError
              ? translate('session.useImageAttachment.permissionDenied', 'Photo permission denied')
              : rootError instanceof MobileFileTooLargeError
                ? rootError.message
                : getErrorMessage(rootError) === CLIPBOARD_IMAGE_TOO_LARGE_ERROR
                  ? translate(
                      'session.useImageAttachment.imageTooLarge',
                      'Image too large to attach'
                    )
                  : translate('session.useImageAttachment.attachFailed', 'Attach failed')
        showToast(
          attachedCount > 0 ? `${formatAttachedCountSummary(attachedCount)} · ${reason}` : reason,
          attachedCount > 0 ? 2500 : 1500
        )
      } finally {
        finish(attempt)
      }
    },
    [
      activeHandle,
      activeHandleRef,
      activeTabId,
      activeTabIdRef,
      agent,
      beforeTerminalSend,
      canSend,
      client,
      connState,
      deviceTokenRef,
      finish,
      getActiveWorktreeConnectionId,
      onError,
      onUploadStart,
      picker,
      showToast
    ]
  )

  return {
    attachImage,
    cancelAttach,
    cancelPendingInlineAttachment,
    isAttachmentBusy: phase !== null,
    isAttaching: phase === 'uploading'
  }
}
