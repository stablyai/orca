import type { DriveWriteView } from '../../shared/google/google-files-types'
import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { callGoogle, googleCallParams } from './google-call'
import { formatDriveWrite } from './google-files-format'

export const GOOGLE_DRIVE_ACTION_HANDLERS: Record<string, CommandHandler> = {
  'drive shortcut': async ({ flags, client, json }) => {
    const result = await callGoogle<DriveWriteView>(client, 'google.drive.shortcut', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      name: getPresentStringFlag(flags, 'name'),
      folder: getPresentStringFlag(flags, 'folder')
    })
    printResult(result, json, formatDriveWrite)
  },
  'drive restore': async ({ flags, client, json }) => {
    const result = await callGoogle<DriveWriteView>(client, 'google.drive.restore', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref')
    })
    printResult(result, json, formatDriveWrite)
  },
  'drive trash': async ({ flags, client, json }) => {
    const result = await callGoogle<DriveWriteView>(client, 'google.drive.trash', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref')
    })
    printResult(result, json, formatDriveWrite)
  },
  'drive copy': async ({ flags, client, json }) => {
    const result = await callGoogle<DriveWriteView>(client, 'google.drive.copy', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      name: getRequiredStringFlag(flags, 'name'),
      folder: getPresentStringFlag(flags, 'folder')
    })
    printResult(result, json, formatDriveWrite)
  },
  'drive rename': async ({ flags, client, json }) => {
    const result = await callGoogle<DriveWriteView>(client, 'google.drive.rename', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      name: getRequiredStringFlag(flags, 'name')
    })
    printResult(result, json, formatDriveWrite)
  }
}
