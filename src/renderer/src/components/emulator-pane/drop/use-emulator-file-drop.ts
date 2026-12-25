import { useRef, useState, type DragEvent } from 'react'
import { useTranslate } from '@/i18n/use-translate'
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
import { emulatorHostTarget } from '@/lib/simulator/runtime/emulator-host-control'
import { EMULATOR_ADD_FILE_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/emulator-runtime-capabilities'
import {
  addFilesToEmulator,
  showDropFailures,
  type EmulatorDropDevice
} from './add-files-to-emulator'

type EmulatorFileDropArgs = {
  worktreeId: string
  /** The device on screen; null while nothing is connected, which refuses drops. */
  deviceId: string | null | undefined
  deviceName: string
}

/** Outside the hook: the React compiler rejects changing state in place. */
function enqueueDrop(sequence: OsFileDropSequence, run: () => Promise<void>): void {
  sequence.deliveryTail = sequence.deliveryTail.then(run)
}

/** Adds files dropped on the pane, from the OS or Orca's file explorer, to the device shown. */
export function useEmulatorFileDrop({ worktreeId, deviceId, deviceName }: EmulatorFileDropArgs) {
  const t = useTranslate()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [sequence] = useState(createOsFileDropSequence)

  /** Fixed at drop time, so a queued drop follows neither the pane nor the workspace elsewhere. */
  const captureDevice = (): EmulatorDropDevice | null => {
    if (!deviceId) {
      return null
    }
    const target = emulatorHostTarget(worktreeId, EMULATOR_ADD_FILE_CAPABILITY)
    // Reported when the drop's turn comes, which can be after earlier drops.
    target.catch(() => {})
    return { worktreeId, deviceId, deviceName, target }
  }

  const ref = useOsFileDropOwner<EmulatorDropDevice | null>(rootRef, {
    consumer: 'main-reader',
    sequence,
    // A queued drop still runs after its pane closes, as explorer drags do.
    isDestinationLive: () => true,
    canAccept: () => Boolean(deviceId),
    captureDestination: captureDevice,
    onDrop: async ({ paths, failures: rejected }, { destination }) => {
      const failures = rejected.map(
        (failure) => getNativeFileDropRejectionMessage(failure).description
      )
      if (destination && paths.length > 0) {
        await addFilesToEmulator(destination, { paths, failures })
      } else if (failures.length > 0) {
        showDropFailures(failures)
      }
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
    if (!hasWorkspaceFileDragType(event.dataTransfer)) {
      return
    }
    const device = captureDevice()
    if (!device) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const dragged = readWorkspaceFileDragPaths(event.dataTransfer)
    if (dragged.status === 'rejected') {
      showDropFailures([getWorkspaceFileDragRejectionMessage(dragged.reason)])
      return
    }
    const source = readWorkspaceFileDragSource(event.dataTransfer)
    if (!source) {
      showDropFailures([
        t(
          'components.emulatorPane.drop.unknownSource',
          'Drag these files from the file explorer to add them.'
        )
      ])
      return
    }
    enqueueDrop(sequence, () =>
      addFilesToEmulator(device, { paths: dragged.paths, sourceHostId: source.executionHostId })
    )
  }

  return { ref, onDragOver, onDrop }
}
