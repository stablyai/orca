import { showDownloadedFileToast } from '@/lib/files/download/downloaded-file-toast'
import { emulatorHostTarget } from '@/lib/simulator/runtime/emulator-host-control'
import { streamDownloadedFile } from '@/runtime/files/reads/runtime-remote-file-download'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  EMULATOR_CAPTURE_CHUNK_BYTES,
  type EmulatorCaptureChunk,
  type EmulatorCaptureHandle
} from '../../../../../shared/emulator/emulator-capture'
import { EMULATOR_DEVICE_ACTIONS_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/emulator-runtime-capabilities'

function screenshotFileName(deviceName: string, at = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const date = [at.getFullYear(), pad(at.getMonth() + 1), pad(at.getDate())].join('-')
  const time = [pad(at.getHours()), pad(at.getMinutes()), pad(at.getSeconds())].join('.')
  const device = deviceName.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Emulator'
  return `${device} ${date} at ${time}.png`
}

/** Captures on the host that runs the device, then saves the file on this computer. */
export async function saveEmulatorScreenshot(
  worktreeId: string,
  device: string | undefined,
  deviceName: string
): Promise<void> {
  const target = await emulatorHostTarget(worktreeId, EMULATOR_DEVICE_ACTIONS_CAPABILITY)
  const suggestedName = screenshotFileName(deviceName)
  // A capture id names a file only on the pairing that took it.
  const expectedEnvironmentPairingRevision =
    target.kind === 'environment'
      ? captureRuntimeEnvironmentRequestRevision(target.environmentId)
      : undefined
  const { captureId } = await callRuntimeRpc<EmulatorCaptureHandle>(
    target,
    'emulator.screenshot',
    { device, worktree: worktreeId },
    { timeoutMs: 120_000, expectedEnvironmentPairingRevision }
  )
  const saved = await streamDownloadedFile(suggestedName, (offset) =>
    callRuntimeRpc<EmulatorCaptureChunk>(
      target,
      'emulator.readCapture',
      { captureId, offset, length: EMULATOR_CAPTURE_CHUNK_BYTES },
      { timeoutMs: 60_000, expectedEnvironmentPairingRevision }
    )
  )
  if (!saved.canceled) {
    showDownloadedFileToast(saved.destinationPath)
  }
}
