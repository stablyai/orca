import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { emulatorErrorText } from '@/lib/simulator/launch/emulator-error-copy'
import { emulatorHostTarget } from '@/lib/simulator/runtime/emulator-host-control'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { EMULATOR_REPAIR_INPUT_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/emulator-runtime-capabilities'

// Restarting the services and stopping the helper takes seconds, far longer on a busy Mac.
const REPAIR_TIMEOUT_MS = 180_000

type UseSimulatorInputRepairArgs = {
  worktreeId: string
  deviceId: string | undefined
  deviceName: string
  /** Connects the pane to the device again; the repair ends its old helper. */
  reattach: (deviceId: string) => Promise<void>
  recheck: () => void
}

/** Asks first, then restarts the simulator's input services and reconnects the pane. */
export function useSimulatorInputRepair({
  worktreeId,
  deviceId,
  deviceName,
  reattach,
  recheck
}: UseSimulatorInputRepairArgs) {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const busyRef = useRef(false)
  const [repairing, setRepairing] = useState(false)
  const [failure, setFailure] = useState<{ deviceId: string; message: string } | null>(null)

  const repairInput = useCallback(
    async (force: boolean): Promise<void> => {
      if (!deviceId || busyRef.current) {
        return
      }
      busyRef.current = true
      const repair = async (): Promise<void> => {
        const confirmed = await confirm({
          title: t('emulator.repair.title', 'Repair input on {{device}}?', { device: deviceName }),
          description: t(
            'emulator.repair.description',
            "This restarts the simulator's system UI and closes its running apps, so unsaved app state may be lost. The simulator stays on."
          ),
          confirmLabel: t('emulator.repair.action', 'Repair input'),
          initialFocus: 'cancel'
        })
        if (!confirmed) {
          return
        }
        setRepairing(true)
        setFailure(null)
        const { repaired } = await callRuntimeRpc<{ repaired: boolean }>(
          await emulatorHostTarget(worktreeId, EMULATOR_REPAIR_INPUT_CAPABILITY),
          'emulator.repairInput',
          { device: deviceId, force, worktree: worktreeId },
          { timeoutMs: REPAIR_TIMEOUT_MS }
        )
        if (repaired) {
          await reattach(deviceId)
        } else {
          toast.info(
            t(
              'emulator.repair.alreadyClear',
              'Device Hub is no longer blocking input, so nothing was restarted.'
            )
          )
          recheck()
        }
      }
      await repair().catch((error: unknown) =>
        setFailure({
          deviceId,
          message: emulatorErrorText(
            error,
            t('emulator.repair.failed', "Couldn't repair the simulator's input.")
          )
        })
      )
      busyRef.current = false
      setRepairing(false)
    },
    [confirm, deviceId, deviceName, reattach, recheck, t, worktreeId]
  )

  const dismissRepairError = useCallback(() => setFailure(null), [])
  return {
    repairing,
    // A failed repair also ends the session, so the message outlives the device's connection.
    repairError: failure && (!deviceId || failure.deviceId === deviceId) ? failure.message : null,
    dismissRepairError,
    repairInput
  }
}
