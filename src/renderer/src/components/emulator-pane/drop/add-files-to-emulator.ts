import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { emulatorErrorText } from '@/lib/simulator/launch/emulator-error-copy'
import { ERROR_TOAST_DURATION } from '@/store/repos/repo-state'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { EmulatorAddedFile } from '../../../../../shared/emulator/emulator-added-file'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { getRuntimePathBasename } from '../../../../../shared/file-access/cross-platform-path'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { stageFileOnServer, type ServerCopy } from './stage-files-on-server'

// Two of the device side's transfer limits plus its short commands: an add can wait behind another.
const ADD_FILE_TIMEOUT_MS = 25 * 60_000
// A drop can hold hundreds of files; past this the messages would bury the device.
const MAX_LISTED_LINES = 5

export type EmulatorDropDevice = {
  worktreeId: string
  deviceId: string
  deviceName: string
  /** The computer that ran the device at drop time; rejects when it can't take files. */
  target: Promise<RuntimeClientTarget>
}

export type DroppedFiles = {
  paths: string[]
  /** Where an Orca drag came from; absent for files dropped from outside Orca on this computer. */
  sourceHostId?: ExecutionHostId
  /** Why other files of the same drop could not be read. */
  failures?: string[]
}

/** One line per file, cut off with a count. */
function boundedLines(lines: string[]): string {
  const hidden = lines.length - MAX_LISTED_LINES
  return hidden > 0
    ? [
        ...lines.slice(0, MAX_LISTED_LINES),
        translate('components.emulatorPane.drop.moreFailures', '…and {{count}} more', {
          count: hidden
        })
      ].join('\n')
    : lines.join('\n')
}

function addedMessage(kind: EmulatorAddedFile['kind'], name: string): string {
  if (kind === 'app') {
    return translate('components.emulatorPane.drop.installed', 'Installed {{name}}', { name })
  }
  return kind === 'photos'
    ? translate('components.emulatorPane.drop.addedToPhotos', 'Added {{name}} to Photos', { name })
    : translate('components.emulatorPane.drop.savedToDownloads', 'Saved {{name}} to Downloads', {
        name
      })
}

function addingMessage(name: string, position: number, total: number): string {
  return total === 1
    ? translate('components.emulatorPane.drop.addingFile', 'Adding {{name}}…', { name })
    : translate(
        'components.emulatorPane.drop.addingFileOfMany',
        'Adding {{name}}… ({{position}} of {{total}})',
        { name, position, total }
      )
}

export function showDropFailures(lines: string[], id?: string | number): void {
  toast.error(boundedLines(lines), {
    id,
    duration: ERROR_TOAST_DURATION,
    className: 'whitespace-pre-line'
  })
}

function deviceHostId(target: RuntimeClientTarget): ExecutionHostId {
  return target.kind === 'environment'
    ? toRuntimeExecutionHostId(target.environmentId)
    : LOCAL_EXECUTION_HOST_ID
}

/** Adds the files one at a time and says in toasts what was added and what was not. */
export async function addFilesToEmulator(
  device: EmulatorDropDevice,
  { paths, sourceHostId, failures = [] }: DroppedFiles
): Promise<void> {
  const toastId = toast.loading(
    translate('components.emulatorPane.drop.adding', 'Adding to {{device}}…', {
      device: device.deviceName
    })
  )
  let target: RuntimeClientTarget
  try {
    target = await device.target
  } catch (error) {
    showDropFailures([emulatorErrorText(error, errorMessage(error))], toastId)
    return
  }
  if (sourceHostId && sourceHostId !== deviceHostId(target)) {
    showDropFailures(
      [
        translate(
          'components.emulatorPane.drop.otherComputer',
          "These files are on another computer than this device, so they can't be added."
        )
      ],
      toastId
    )
    return
  }
  const added: string[] = []
  const failed = [...failures]
  for (const [index, source] of paths.entries()) {
    const name = getRuntimePathBasename(source)
    toast.loading(addingMessage(name, index + 1, paths.length), { id: toastId })
    let copy: ServerCopy | null = null
    try {
      if (target.kind === 'environment' && !sourceHostId) {
        copy = await stageFileOnServer(device.worktreeId, target.environmentId, source)
      }
      const result = await callRuntimeRpc<EmulatorAddedFile>(
        target,
        'emulator.addFile',
        { path: copy?.path ?? source, device: device.deviceId, worktree: device.worktreeId },
        { timeoutMs: ADD_FILE_TIMEOUT_MS }
      )
      added.push(addedMessage(result.kind, result.name ?? name))
    } catch (error) {
      failed.push(`${name}: ${emulatorErrorText(error, errorMessage(error))}`)
    }
    await copy?.discard()
  }
  if (added.length > 0) {
    const summary =
      added.length > MAX_LISTED_LINES
        ? translate('components.emulatorPane.drop.addedCount', 'Added {{count}} files', {
            count: added.length,
            defaultValue_one: 'Added {{count}} file'
          })
        : added.join('\n')
    toast.success(summary, { id: toastId, className: 'whitespace-pre-line' })
  }
  if (failed.length > 0) {
    showDropFailures(failed, added.length > 0 ? undefined : toastId)
  }
}
