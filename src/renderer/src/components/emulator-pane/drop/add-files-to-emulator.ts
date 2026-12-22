import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { emulatorErrorText } from '@/lib/simulator/launch/emulator-error-copy'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { EmulatorAddedFile } from '../../../../../shared/emulator/emulator-added-file'
import { getRuntimePathBasename } from '../../../../../shared/file-access/cross-platform-path'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { stageFileOnServer, type ServerCopy } from './stage-files-on-server'

// Two of the device side's transfer limits plus its short commands: an add can wait behind another.
const ADD_FILE_TIMEOUT_MS = 25 * 60_000
// A drop can hold hundreds of files; past this the messages would bury the device.
const MAX_LISTED_LINES = 5

export type EmulatorFileDrop = {
  worktreeId: string
  /** The computer that ran the device at drop time; throws when that was unclear. */
  target: () => RuntimeClientTarget
  deviceId: string
  deviceName: string
  paths: string[]
  /** The paths are on this computer, so a paired server needs its own copy first. */
  fromThisComputer: boolean
}

/** One line per file, cut off with a count. */
export function boundedLines(lines: string[]): string {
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

/** Adds the files one at a time; returns one line per file that could not be added. */
export async function addFilesToEmulator(drop: EmulatorFileDrop): Promise<string[]> {
  const toastId = toast.loading(
    translate('components.emulatorPane.drop.adding', 'Adding to {{device}}…', {
      device: drop.deviceName
    })
  )
  const added: string[] = []
  const failures: string[] = []
  for (const source of drop.paths) {
    const name = getRuntimePathBasename(source)
    toast.loading(
      translate('components.emulatorPane.drop.addingFile', 'Adding {{name}}…', { name }),
      { id: toastId }
    )
    let copy: ServerCopy | null = null
    try {
      const target = drop.target()
      if (target.kind === 'environment' && drop.fromThisComputer) {
        copy = await stageFileOnServer(drop.worktreeId, target.environmentId, source)
      }
      const result = await callRuntimeRpc<EmulatorAddedFile>(
        target,
        'emulator.addFile',
        { path: copy?.path ?? source, device: drop.deviceId, worktree: drop.worktreeId },
        { timeoutMs: ADD_FILE_TIMEOUT_MS }
      )
      added.push(addedMessage(result.kind, result.name ?? name))
    } catch (error) {
      failures.push(`${name}: ${emulatorErrorText(error, String(error))}`)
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
  } else {
    toast.dismiss(toastId)
  }
  return failures
}
