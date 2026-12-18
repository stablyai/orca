// IPC entry points for proven pairing links: staged progress reaches the requesting window and only
// that window may cancel over this request id, until the handoff commits.
import { ipcMain } from 'electron'
import {
  PAIRING_VERIFICATION_CANCEL_CHANNEL,
  PAIRING_VERIFICATION_STAGE_CHANNEL,
  type PairingVerificationStageEvent
} from '../../../../shared/remote-runtime/pairing/remote-pairing-verification'
import {
  beginPairingVerification,
  cancelPairingVerification
} from './runtime-environment-pairing-cancellation'
import { verifyAndAddRuntimeEnvironmentFromPairingCode } from './runtime-environment-pairing-verification'
import { publishVerifiedPairing } from './runtime-environment-verified-pairing-publish'

export function registerRuntimeEnvironmentPairingVerificationHandlers({
  getUserDataPath,
  invalidateTransport
}: {
  getUserDataPath: () => string
  invalidateTransport: (environmentId: string) => Promise<void> | void
}): void {
  ipcMain.handle(
    'runtimeEnvironments:verifyAndAddFromPairingCode',
    async (
      event,
      args: {
        name: string
        pairingCode: string
        allowLoopback?: boolean
        requestId?: string
      }
    ) => {
      const requestId = typeof args.requestId === 'string' ? args.requestId : undefined
      const sendStage = (stage: PairingVerificationStageEvent['stage']): void => {
        if (!requestId || event.sender.isDestroyed()) {
          return
        }
        event.sender.send(PAIRING_VERIFICATION_STAGE_CHANNEL, { requestId, stage })
      }
      const pending = beginPairingVerification(requestId, event.sender.id, sendStage)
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
        pending.end()
      }
    }
  )
  ipcMain.handle(PAIRING_VERIFICATION_CANCEL_CHANNEL, (event, args: { requestId?: unknown }) => {
    if (typeof args?.requestId === 'string') {
      return cancelPairingVerification(args.requestId, event.sender.id)
    }
    return 'not-found'
  })
}
