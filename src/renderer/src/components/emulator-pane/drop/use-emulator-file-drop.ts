import { useCallback, useLayoutEffect, useRef, useState, type DragEvent } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { getNativeFileDropRejectionMessage } from '@/lib/files/drop/native-file-drop-rejection-message'
import {
  createOsFileDropSequence,
  useOsFileDropOwner,
  type OsFileDropSequence
} from '@/lib/files/drop/use-os-file-drop-owner'
import {
  getWorkspaceFileDragRejectionMessage,
  hasWorkspaceFileDragType,
  readWorkspaceFileDragPaths,
  readWorkspaceFileDragSource
} from '@/lib/files/drop/workspace-file-drag'
import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { addFilesToEmulator, boundedLines } from './add-files-to-emulator'

type EmulatorFileDropArgs = {
  worktreeId: string
  /** The device on screen; null while nothing is connected, which refuses drops. */
  deviceId: string | null | undefined
  deviceName: string | null | undefined
  /** False while the pane is mounted but hidden behind another tab. */
  isActive: boolean
}

type DropDestination = { deviceId: string; target: () => RuntimeClientTarget }

/** Resolved once, so a queued drop cannot follow the workspace to another computer. */
function captureTarget(worktreeId: string): () => RuntimeClientTarget {
  try {
    const target = emulatorRuntimeTarget(worktreeId)
    return () => target
  } catch (error) {
    return () => {
      throw error
    }
  }
}

/** Why an Orca drag cannot be added, or null. Its files must be on the computer running the device. */
function explorerDragRefusal(
  captured: () => RuntimeClientTarget,
  dataTransfer: DataTransfer
): string | null {
  const source = readWorkspaceFileDragSource(dataTransfer)
  if (!source) {
    return translate(
      'components.emulatorPane.drop.unknownSource',
      'Drag these files from the file explorer to add them.'
    )
  }
  try {
    const target = captured()
    const deviceHost =
      target.kind === 'environment' ? toRuntimeExecutionHostId(target.environmentId) : 'local'
    return source.executionHostId === deviceHost
      ? null
      : translate(
          'components.emulatorPane.drop.otherComputer',
          "These files are on another computer than this device, so they can't be added."
        )
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** Runs after earlier drops. Outside the hook: the React compiler rejects changing state in place. */
function enqueueDrop(sequence: OsFileDropSequence, run: () => Promise<void>): void {
  sequence.deliveryTail = sequence.deliveryTail.then(run)
}

export function useEmulatorFileDrop({
  worktreeId,
  deviceId,
  deviceName,
  isActive
}: EmulatorFileDropArgs) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [sequence] = useState(createOsFileDropSequence)
  // Tied to its device, so switching devices drops a stale message.
  const [failed, setFailed] = useState<{ device: string; lines: string[] } | null>(null)

  // Stale once another device shows; a lost stream has no device until it reconnects.
  if (failed && deviceId && failed.device !== deviceId) {
    setFailed(null)
  }

  const shownDeviceRef = useRef<string | null | undefined>(null)
  useLayoutEffect(() => {
    shownDeviceRef.current = isActive ? deviceId : null
  }, [deviceId, isActive])

  /** Appends, so an earlier drop's failures survive a later one finishing. */
  const report = useCallback((device: string, lines: string[]) => {
    // The banner belongs to the device on screen; a closed, hidden or switched pane toasts instead.
    if (lines.length > 0 && (!rootRef.current || shownDeviceRef.current !== device)) {
      toast.error(boundedLines(lines), { className: 'whitespace-pre-line' })
    } else if (lines.length > 0) {
      setFailed((previous) => ({
        device,
        lines: [...(previous?.device === device ? previous.lines : []), ...lines]
      }))
    }
  }, [])

  const add = useCallback(
    (
      paths: string[],
      fromThisComputer: boolean,
      { deviceId: device, target }: DropDestination,
      failures: string[] = []
    ) =>
      addFilesToEmulator({
        worktreeId,
        target,
        deviceId: device,
        deviceName: deviceName ?? device,
        paths,
        fromThisComputer
      }).then((addFailures) => report(device, [...failures, ...addFailures])),
    [deviceName, report, worktreeId]
  )

  const ref = useOsFileDropOwner<DropDestination | null>(rootRef, {
    consumer: 'main-reader',
    sequence,
    // A queued drop still runs after its pane closes, as explorer drags do; `report` then toasts.
    isDestinationLive: () => true,
    canAccept: () => Boolean(deviceId),
    // The device shown at drop time, even if the pane switches while earlier files copy.
    captureDestination: () => {
      setFailed(null)
      return deviceId ? { deviceId, target: captureTarget(worktreeId) } : null
    },
    onDrop: ({ paths, failures }, { destination }) => {
      const rejected = failures.map(
        (failure) => getNativeFileDropRejectionMessage(failure).description
      )
      if (!destination) {
        return
      }
      if (paths.length === 0) {
        report(destination.deviceId, rejected)
        return
      }
      return add(paths, true, destination, rejected)
    }
  })

  const onDragOver = (event: DragEvent): void => {
    if (deviceId && hasWorkspaceFileDragType(event.dataTransfer)) {
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = 'copy'
    }
  }

  const onDrop = (event: DragEvent): void => {
    if (!deviceId || !hasWorkspaceFileDragType(event.dataTransfer)) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    setFailed(null)
    const dragged = readWorkspaceFileDragPaths(event.dataTransfer)
    if (dragged.status === 'rejected') {
      report(deviceId, [getWorkspaceFileDragRejectionMessage(dragged.reason)])
      return
    }
    const target = captureTarget(worktreeId)
    const refusal = explorerDragRefusal(target, event.dataTransfer)
    if (refusal) {
      report(deviceId, [refusal])
      return
    }
    enqueueDrop(sequence, () => add(dragged.paths, false, { deviceId, target }))
  }

  const error = failed ? boundedLines(failed.lines) : null
  const dismissError = useCallback(() => setFailed(null), [])
  return { error, dismissError, rootProps: { ref, onDragOver, onDrop } }
}
