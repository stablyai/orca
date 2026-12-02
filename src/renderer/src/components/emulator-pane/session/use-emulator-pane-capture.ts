import { useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { streamDownloadedFile } from '@/runtime/files/reads/runtime-remote-file-download'
import { showDownloadedFileToast } from '@/lib/files/download/downloaded-file-toast'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { RuntimeFileReadChunkResult } from '../../../../../shared/file-content/runtime-file-read'

const CAPTURE_CHUNK_BYTES = 384 * 1024

type CaptureHandle = { captureId: string; byteLength: number }

function captureFileName(deviceName: string, at = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const date = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
  const time = `${pad(at.getHours())}.${pad(at.getMinutes())}.${pad(at.getSeconds())}`
  const device = deviceName.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Emulator'
  return `${device} ${date} at ${time}.png`
}

// Paged like a remote file download: replies from a paired host cap at 4 MiB.
async function saveCapture(
  worktreeId: string,
  handle: CaptureHandle,
  suggestedName: string
): Promise<void> {
  const target = emulatorRuntimeTarget(worktreeId)
  const result = await streamDownloadedFile(suggestedName, (offset) =>
    callRuntimeRpc<RuntimeFileReadChunkResult>(
      target,
      'emulator.readCapture',
      { captureId: handle.captureId, offset, length: CAPTURE_CHUNK_BYTES },
      { timeoutMs: 60_000 }
    )
  )
  if (!result.canceled) {
    showDownloadedFileToast(result.destinationPath)
  }
}

async function takeScreenshot(worktreeId: string, deviceName: string): Promise<void> {
  try {
    const handle = await callRuntimeRpc<CaptureHandle>(
      emulatorRuntimeTarget(worktreeId),
      'emulator.screenshot',
      { worktree: worktreeId },
      { timeoutMs: 60_000 }
    )
    await saveCapture(worktreeId, handle, captureFileName(deviceName))
  } catch (error) {
    toast.error(
      extractIpcErrorMessage(
        error,
        translate(
          'auto.components.emulator.pane.capture.screenshotFailed',
          "Couldn't take a screenshot."
        )
      )
    )
  }
}

export function useEmulatorPaneCapture({
  worktreeId,
  deviceName
}: {
  worktreeId: string
  deviceName: string
}) {
  const [isCapturing, setIsCapturing] = useState(false)
  return {
    isCapturing,
    onScreenshot: () => {
      setIsCapturing(true)
      void takeScreenshot(worktreeId, deviceName).finally(() => setIsCapturing(false))
    }
  }
}
