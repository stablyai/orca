import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { emulatorErrorText } from '@/lib/simulator/launch/emulator-error-copy'
import { emulatorHostTarget } from '@/lib/simulator/runtime/emulator-host-control'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { EMULATOR_REPAIR_INPUT_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/emulator-runtime-capabilities'

// Restarting the services and stopping the helper takes seconds, far longer on a busy Mac.
const REPAIR_TIMEOUT_MS = 180_000

type UseSimulatorInputRepairArgs = {
  worktreeId: string
  deviceId: string | undefined
  selectedUdid: string | null
  deviceName: string
  /** Connects the pane to the device again; the repair ends its old helper. */
  reattach: (deviceId: string) => Promise<boolean>
}

/** Whether another workspace shows this simulator and would disconnect with this one. */
async function isSharedSimulator(
  target: RuntimeClientTarget,
  worktreeId: string,
  deviceId: string
): Promise<boolean> {
  const { sessions } = await callRuntimeRpc<
    Extract<RpcResultByMethod['emulator.list'], { sessions: unknown }>
  >(target, 'emulator.list', {})
  return sessions.some((row) => row.deviceUdid === deviceId && row.worktreeId !== worktreeId)
}

/** Asks first, then restarts the simulator's input services and reconnects the pane. */
export function useSimulatorInputRepair({
  worktreeId,
  deviceId,
  selectedUdid,
  deviceName,
  reattach
}: UseSimulatorInputRepairArgs) {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const busyRef = useRef(false)
  const [repairing, setRepairing] = useState(false)
  const [failure, setFailure] = useState<{ deviceId: string; message: string } | null>(null)

  // The pane as it is once the restart finishes, not as it was at the click; null after unmount.
  const paneRef = useRef<Pick<UseSimulatorInputRepairArgs, 'reattach' | 'selectedUdid'> | null>(
    null
  )
  useLayoutEffect(() => {
    paneRef.current = { reattach, selectedUdid }
    return () => {
      paneRef.current = null
    }
  }, [reattach, selectedUdid])

  const repairInput = useCallback(async (): Promise<void> => {
    if (!deviceId || busyRef.current) {
      return
    }
    busyRef.current = true
    const repair = async (): Promise<void> => {
      const target = await emulatorHostTarget(worktreeId, EMULATOR_REPAIR_INPUT_CAPABILITY)
      const shared = await isSharedSimulator(target, worktreeId, deviceId)
      const warning = t(
        'emulator.repair.description',
        "This restarts the simulator's system UI and closes its running apps, so unsaved app state may be lost. The simulator stays on."
      )
      const confirmed = await confirm({
        title: t('emulator.repair.title', 'Repair input on {{device}}?', { device: deviceName }),
        description: shared
          ? `${warning}\n\n${t('emulator.repair.shared', 'Other workspaces are using this simulator too, and will be disconnected.')}`
          : warning,
        descriptionClassName: 'whitespace-pre-line',
        confirmLabel: t('emulator.repair.action', 'Repair input'),
        initialFocus: 'cancel'
      })
      if (!confirmed) {
        return
      }
      setRepairing(true)
      setFailure(null)
      const { reconnect } = await callRuntimeRpc(
        target,
        'emulator.repairInput',
        { device: deviceId, worktree: worktreeId },
        { timeoutMs: REPAIR_TIMEOUT_MS }
      )
      const pane = paneRef.current
      if (reconnect && pane?.selectedUdid === deviceId && (await pane.reattach(deviceId))) {
        toast.info(
          t(
            'emulator.repair.restarted',
            "Restarted the simulator's input services. Try a tap to check that input works."
          )
        )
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
  }, [confirm, deviceId, deviceName, t, worktreeId])

  const dismissRepairError = useCallback(() => setFailure(null), [])
  return {
    repairing,
    // A failed repair also ends the session, so the message outlives the device's connection.
    repairError: failure && (!deviceId || failure.deviceId === deviceId) ? failure.message : null,
    dismissRepairError,
    repairInput
  }
}
