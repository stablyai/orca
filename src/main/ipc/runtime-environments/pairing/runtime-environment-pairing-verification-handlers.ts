// IPC entry points for proven pairing links: staged progress reaches the requesting window, and only
// that window may cancel its attempt token until the handoff commits or the window is destroyed.
import type { IpcHandleListener, IpcHandleRegistrar } from '../../lazy-ipc-group'
import {
  PAIRING_VERIFICATION_CANCEL_CHANNEL,
  PAIRING_VERIFICATION_STAGE_CHANNEL,
  type PairingVerificationStageEvent
} from '#shared/remote-runtime/pairing/remote-pairing-verification'
import {
  beginPairingVerification,
  cancelPairingVerification,
  cancelPairingVerificationOnSenderDestroyed
} from './runtime-environment-pairing-cancellation'
import { verifyAndAddRuntimeEnvironmentFromPairingCode } from '../../../runtime/environments/pairing/runtime-environment-pairing-verification'
import { publishVerifiedPairing } from '../../../runtime/environments/pairing/runtime-environment-verified-pairing-publish'

export function registerRuntimeEnvironmentPairingVerificationHandlers(
  {
    getUserDataPath,
    invalidateTransport,
    isFullTrustDocument
  }: {
    getUserDataPath: () => string
    invalidateTransport: (environmentId: string) => Promise<void> | void
    isFullTrustDocument: (event: Parameters<IpcHandleListener>[0]) => boolean
  },
  ipc: IpcHandleRegistrar
): void {
  ipc.handle(
    'runtimeEnvironments:verifyAndAddFromPairingCode',
    async (
      event,
      args: {
        name: string
        pairingCode: string
        allowLoopback?: boolean
        requestId?: string
        cancelToken?: string
      }
    ) => {
      if (!isFullTrustDocument(event)) {
        throw new Error('Adding a paired server requires a full Orca window.')
      }
      const requestId = typeof args.requestId === 'string' ? args.requestId : undefined
      const cancelToken =
        typeof args.cancelToken === 'string' && args.cancelToken.length > 0
          ? args.cancelToken
          : undefined
      const sender = event.sender
      const senderId = sender.id
      const sendStage = (stage: PairingVerificationStageEvent['stage']): void => {
        if (!requestId || sender.isDestroyed()) {
          return
        }
        sender.send(PAIRING_VERIFICATION_STAGE_CHANNEL, { requestId, stage })
      }
      const pending = beginPairingVerification(requestId, senderId, cancelToken, sendStage)
      const cancelOnSenderDestroyed = (): void => {
        if (requestId) {
          cancelPairingVerificationOnSenderDestroyed(requestId, senderId)
        }
      }
      if (requestId) {
        if (sender.isDestroyed()) {
          cancelOnSenderDestroyed()
        } else {
          sender.once('destroyed', cancelOnSenderDestroyed)
        }
      }
      try {
        const result = await verifyAndAddRuntimeEnvironmentFromPairingCode(
          getUserDataPath(),
          args,
          {
            ...(pending.signal ? { signal: pending.signal } : {}),
            onStage: pending.reportStage,
            onCommit: pending.markCommitted
          }
        )
        if (result.ok) {
          await publishVerifiedPairing(
            getUserDataPath(),
            result,
            result.updatedExisting ? { invalidateTransport } : null
          )
        }
        return result
      } finally {
        if (requestId) {
          sender.removeListener('destroyed', cancelOnSenderDestroyed)
        }
        pending.end()
      }
    }
  )
  ipc.handle(
    PAIRING_VERIFICATION_CANCEL_CHANNEL,
    (event, args: { requestId?: unknown; cancelToken?: unknown }) => {
      if (typeof args?.requestId === 'string' && typeof args?.cancelToken === 'string') {
        return cancelPairingVerification(args.requestId, event.sender.id, args.cancelToken)
      }
      return 'not-found'
    }
  )
}
