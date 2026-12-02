import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { streamDownloadedFile } from '@/runtime/files/reads/runtime-remote-file-download'
import { showDownloadedFileToast } from '@/lib/files/download/downloaded-file-toast'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { RuntimeFileReadChunkResult } from '../../../../../shared/file-content/runtime-file-read'

const CAPTURE_CHUNK_BYTES = 384 * 1024
// Pulling a long Android recording off the device can take a while.
const RECORD_STOP_TIMEOUT_MS = 180_000
// Picks up a recorder that ends on its own (Android's time limit, a device shutdown).
const RECORD_STATUS_POLL_MS = 3_000

export type EmulatorCaptureActivity = 'screenshot' | 'record' | 'stop' | null

type CaptureHandle = { captureId: string; byteLength: number }

/** `endedAt` is set when the recorder ended on its own and the movie still waits to be saved. */
export type EmulatorRecordingState = { startedAt: number; endedAt: number | null }

type RecordStatus = { startedAt: number | null; endedAt: number | null }

type CaptureFlow = {
  worktreeId: string
  deviceName: string
  recording: EmulatorRecordingState | null
  setActivity: (activity: EmulatorCaptureActivity) => void
  setRecording: (recording: EmulatorRecordingState | null) => void
}

function fetchRecordingState(worktreeId: string): Promise<EmulatorRecordingState | null> {
  return callRuntimeRpc<RecordStatus>(emulatorRuntimeTarget(worktreeId), 'emulator.recordStatus', {
    worktree: worktreeId
  }).then((status) =>
    status.startedAt === null ? null : { startedAt: status.startedAt, endedAt: status.endedAt }
  )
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
      flow.setRecording({ startedAt, endedAt: null })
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
      const previous = flow.recording
      flow.setRecording(null)
      let handle: CaptureHandle
      try {
        handle = await callRuntimeRpc<CaptureHandle>(
          emulatorRuntimeTarget(flow.worktreeId),
          'emulator.recordStop',
          { worktree: flow.worktreeId },
          { timeoutMs: RECORD_STOP_TIMEOUT_MS }
        )
      } catch (error) {
        // The host keeps a recording whose stop failed; show whatever it still holds.
        flow.setRecording(await fetchRecordingState(flow.worktreeId).catch(() => previous))
        throw error
      }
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
  const [recording, setRecording] = useState<EmulatorRecordingState | null>(null)

  // A remounted pane picks up a recording the host is still running, even once its session ended.
  useEffect(() => {
    let cancelled = false
    void fetchRecordingState(worktreeId)
      .then((state) => {
        if (!cancelled) {
          setRecording(state)
        }
      })
      .catch(() => {
        if (!cancelled && !isLive) {
          setRecording(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [isLive, streamKey, worktreeId])

  const isRunning = recording !== null && recording.endedAt === null
  useEffect(() => {
    if (!isRunning || activity === 'stop') {
      return
    }
    let cancelled = false
    const dispose = installWindowVisibilityInterval({
      intervalMs: RECORD_STATUS_POLL_MS,
      run: () =>
        void fetchRecordingState(worktreeId)
          .then((state) => {
            if (!cancelled) {
              setRecording(state)
            }
          })
          .catch(() => {})
    })
    return () => {
      cancelled = true
      dispose()
    }
  }, [isRunning, activity, worktreeId])

  const flow: CaptureFlow = { worktreeId, deviceName, recording, setActivity, setRecording }
  return {
    activity,
    recording,
    onScreenshot: () => void takeScreenshot(flow),
    onToggleRecording: () => void (recording === null ? startRecording(flow) : stopRecording(flow))
  }
}
