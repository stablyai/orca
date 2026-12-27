import { useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { emulatorErrorText } from '@/lib/simulator/launch/emulator-error-copy'
import { emulatorHostTarget } from '@/lib/simulator/runtime/emulator-host-control'
import { displayIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { EMULATOR_DEVICE_ACTIONS_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/emulator-runtime-capabilities'
import type { EmulatorRotateDirection } from './emulator-rotation'
import { saveEmulatorScreenshot } from './save-emulator-screenshot'

type EmulatorDeviceActionsArgs = {
  worktreeId: string
  /** Named in every call, so a device switched from the CLI meanwhile is not the one acted on. */
  deviceId: string | undefined
  deviceName: string
  sendButton: (name: string) => Promise<void>
  sendRotate: (direction?: EmulatorRotateDirection) => Promise<unknown>
}

/** The toolbar's work on the connected device; a failure is shown as a toast. */
export function useEmulatorDeviceActions({
  worktreeId,
  deviceId,
  deviceName,
  sendButton,
  sendRotate
}: EmulatorDeviceActionsArgs) {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)

  const callDevice = async (
    method: 'emulator.button' | 'emulator.openUrl',
    params: object,
    timeoutMs: number
  ): Promise<void> => {
    const target = await emulatorHostTarget(worktreeId, EMULATOR_DEVICE_ACTIONS_CAPABILITY)
    await callRuntimeRpc(
      target,
      method,
      { ...params, device: deviceId, worktree: worktreeId },
      { timeoutMs }
    )
  }
  const runWhileBusy = (work: Promise<void>, fallback: string): void => {
    setBusy(true)
    void work
      .catch((error: unknown) => {
        // Saving goes through Electron, which wraps its errors.
        toast.error(displayIpcErrorMessage(emulatorErrorText(error, fallback)) ?? fallback)
      })
      .finally(() => setBusy(false))
  }
  const send = (work: Promise<unknown>): void => {
    void work.catch((error: unknown) =>
      toast.error(
        emulatorErrorText(
          error,
          t('emulator.actions.failed', "The device didn't respond. Try again.")
        ),
        // Repeated presses replace the message instead of stacking it.
        { id: 'emulator-control-failed' }
      )
    )
  }

  return {
    busy,
    pressButton: (name: string) => send(sendButton(name)),
    rotate: (direction?: EmulatorRotateDirection) => send(sendRotate(direction)),
    shake: () =>
      runWhileBusy(
        callDevice('emulator.button', { name: 'shake' }, 30_000),
        t('emulator.actions.shakeFailed', "Couldn't shake the device.")
      ),
    takeScreenshot: () =>
      runWhileBusy(
        saveEmulatorScreenshot(worktreeId, deviceId, deviceName),
        t('emulator.actions.screenshotFailed', "Couldn't take a screenshot.")
      ),
    /** Resolves to why the link didn't open, or null once it did. */
    openUrl: (url: string): Promise<string | null> =>
      callDevice('emulator.openUrl', { url }, 45_000).then(
        () => null,
        (error: unknown) =>
          emulatorErrorText(error, t('emulator.actions.openUrlFailed', "Couldn't open the link."))
      )
  }
}
