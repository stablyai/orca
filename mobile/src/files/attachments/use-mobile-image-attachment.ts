import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { useMediaPicker } from '../../platform/media-picking/media-picker'
import {
  ImageLibraryPermissionError,
  type MobileImageSource
} from '../../platform/media-picking/media-picker-contract'
import { attachMobileImageToTerminal } from './mobile-image-attachment'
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
  readonly onSuccess: () => void
  readonly onError: () => void
  readonly beforeTerminalSend?: (terminal: string) => Promise<boolean>
}

type MobileImageAttachment = {
  readonly attachImage: (source: MobileImageSource, beforePick?: () => void) => Promise<void>
  readonly isAttachmentBusy: boolean
  // Show upload progress after picker completion so the host transfer cannot look like a no-op.
  readonly isAttaching: boolean
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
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
  onSuccess,
  onError,
  beforeTerminalSend
}: UseMobileImageAttachmentArgs): MobileImageAttachment {
  const [phase, setPhase] = useState<'picking' | 'uploading' | null>(null)
  const inFlight = useRef(false)
  const scope = useRef(0)
  useLayoutEffect(
    () => () => {
      scope.current += 1
    },
    [activeHandle, activeTabId, client]
  )
  const picker = useMediaPicker()
  const attachImage = useCallback(
    async (source: MobileImageSource, beforePick?: () => void): Promise<void> => {
      const origin = scope.current
      const isCurrent = () =>
        scope.current === origin &&
        activeHandleRef.current === activeHandle &&
        activeTabIdRef.current === activeTabId
      if (inFlight.current || !client || !activeHandle || !canSend || !isCurrent()) {
        return
      }
      inFlight.current = true
      setPhase('picking')
      try {
        if (beforePick) {
          beforePick()
          // Let the inline dock leave the tree and return focus before the shell opens a chooser.
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
          if (!isCurrent()) {
            return
          }
        }
        const sent = await attachMobileImageToTerminal(source, {
          client,
          agent,
          terminal: activeHandle,
          deviceToken: deviceTokenRef.current,
          getConnectionId: getActiveWorktreeConnectionId,
          pickImage: picker.pickImage,
          onUploadStart: () => setPhase('uploading'),
          fitImage: fitMobileAgentImage,
          beforeTerminalSend,
          isCurrent
        })
        if (sent && isCurrent()) {
          onSuccess()
        }
      } catch (error) {
        if (!isCurrent()) {
          return
        }
        onError()
        if (connState !== 'connected') {
          showToast(
            translate('session.useImageAttachment.disconnected', 'Attach failed (disconnected)'),
            1500
          )
          return
        }
        if (error instanceof ImageLibraryPermissionError) {
          showToast(
            translate('session.useImageAttachment.permissionDenied', 'Photo permission denied'),
            1500
          )
          return
        }
        if (getErrorMessage(error) === 'Clipboard image is too large') {
          showToast(
            translate('session.useImageAttachment.imageTooLarge', 'Image too large to attach'),
            1500
          )
          return
        }
        showToast(translate('session.useImageAttachment.attachFailed', 'Attach failed'), 1500)
      } finally {
        inFlight.current = false
        setPhase(null)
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
      getActiveWorktreeConnectionId,
      onError,
      onSuccess,
      picker,
      showToast
    ]
  )

  return { attachImage, isAttachmentBusy: phase !== null, isAttaching: phase === 'uploading' }
}
