import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { streamDownloadedFile } from '@/runtime/files/reads/runtime-remote-file-download'
import { showDownloadedFileToast } from '@/lib/files/download/downloaded-file-toast'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { RuntimeFileReadChunkResult } from '../../../../../shared/file-content/runtime-file-read'

const CAPTURE_CHUNK_BYTES = 384 * 1024
// Pulling a long Android recording off the device can take a while.
const RECORD_STOP_TIMEOUT_MS = 180_000

export type EmulatorCaptureActivity = 'screenshot' | 'record' | 'stop' | null

type CaptureHandle = { captureId: string; byteLength: number }

type CaptureFlow = {
  worktreeId: string
  deviceName: string
  setActivity: (activity: EmulatorCaptureActivity) => void
  setRecordingStartedAt: (startedAt: number | null) => void
}

function captureFileName(deviceName: string, extension: 'png' | 'mp4', at = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const date = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
  const time = `${pad(at.getHours())}.${pad(at.getMinutes())}.${pad(at.getSeconds())}`
  const device = deviceName.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Emulator'
  return `${device} ${date} at ${time}.${extension}`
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

async function runCaptureStep(
  flow: CaptureFlow,
  activity: Exclude<EmulatorCaptureActivity, null>,
  step: () => Promise<void>,
  failure: string
): Promise<void> {
  flow.setActivity(activity)
  try {
    await step()
  } catch (error) {
    toast.error(extractIpcErrorMessage(error, failure))
  } finally {
    flow.setActivity(null)
  }
}

function takeScreenshot(flow: CaptureFlow): Promise<void> {
  return runCaptureStep(
    flow,
    'screenshot',
    async () => {
      const handle = await callRuntimeRpc<CaptureHandle>(
        emulatorRuntimeTarget(flow.worktreeId),
        'emulator.screenshot',
        { worktree: flow.worktreeId },
        { timeoutMs: 60_000 }
      )
      await saveCapture(flow.worktreeId, handle, captureFileName(flow.deviceName, 'png'))
    },
    translate(
      'auto.components.emulator.pane.capture.screenshotFailed',
      "Couldn't take a screenshot."
    )
  )
}

function startRecording(flow: CaptureFlow): Promise<void> {
  return runCaptureStep(
    flow,
    'record',
    async () => {
      const { startedAt } = await callRuntimeRpc<{ startedAt: number }>(
        emulatorRuntimeTarget(flow.worktreeId),
        'emulator.recordStart',
        { worktree: flow.worktreeId },
        { timeoutMs: 30_000 }
      )
      flow.setRecordingStartedAt(startedAt)
    },
    translate(
      'auto.components.emulator.pane.capture.recordStartFailed',
      "Couldn't start recording."
    )
  )
}

function stopRecording(flow: CaptureFlow): Promise<void> {
  return runCaptureStep(
    flow,
    'stop',
    async () => {
      // The host forgets the recording once asked to stop, whether or not saving succeeds.
      flow.setRecordingStartedAt(null)
      const handle = await callRuntimeRpc<CaptureHandle>(
        emulatorRuntimeTarget(flow.worktreeId),
        'emulator.recordStop',
        { worktree: flow.worktreeId },
        { timeoutMs: RECORD_STOP_TIMEOUT_MS }
      )
      await saveCapture(flow.worktreeId, handle, captureFileName(flow.deviceName, 'mp4'))
    },
    translate(
      'auto.components.emulator.pane.capture.recordStopFailed',
      "Couldn't save the recording."
    )
  )
}

export function useEmulatorPaneCapture({
  worktreeId,
  deviceName,
  isLive,
  streamKey
}: {
  worktreeId: string
  deviceName: string
  isLive: boolean
  streamKey: string | number | null | undefined
}) {
  const [activity, setActivity] = useState<EmulatorCaptureActivity>(null)
  const [recordingStartedAt, setRecordingStartedAt] = useState<number | null>(null)

  // A remounted pane picks up a recording the host is still running.
  useEffect(() => {
    if (!isLive) {
      setRecordingStartedAt(null)
      return
    }
    let cancelled = false
    void callRuntimeRpc<{ startedAt: number | null }>(
      emulatorRuntimeTarget(worktreeId),
      'emulator.recordStatus',
      { worktree: worktreeId }
    )
      .then((status) => {
        if (!cancelled) {
          setRecordingStartedAt(status.startedAt)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [isLive, streamKey, worktreeId])

  const flow: CaptureFlow = { worktreeId, deviceName, setActivity, setRecordingStartedAt }
  return {
    activity,
    recordingStartedAt,
    onScreenshot: () => void takeScreenshot(flow),
    onToggleRecording: () =>
      void (recordingStartedAt === null ? startRecording(flow) : stopRecording(flow))
  }
}
