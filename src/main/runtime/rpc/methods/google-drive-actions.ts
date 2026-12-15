import {
  renameDrive,
  copyDrive,
  trashDrive,
  restoreDrive,
  shortcutDrive
} from '../../../google/google-drive-actions'
import {
  DriveRenameParams,
  DriveCopyParams,
  DriveTrashParams,
  DriveRestoreParams,
  DriveShortcutParams
} from '../../../../shared/rpc-contract/google-drive-actions-params'
import { defineMethod } from '../core'
import { googleApiForCaller, googleWriteAskedBy } from '../google-caller-api'

export const GOOGLE_DRIVE_ACTION_METHODS = [
  defineMethod({
    name: 'google.drive.shortcut',
    permission: 'workspace',
    share: 'not-shared',
    params: DriveShortcutParams,
    handler: async (params, context) =>
      shortcutDrive(await googleApiForCaller(params, context), {
        ...params,
        askedBy: await googleWriteAskedBy(params, context)
      })
  }),
  defineMethod({
    name: 'google.drive.restore',
    permission: 'workspace',
    share: 'not-shared',
    params: DriveRestoreParams,
    handler: async (params, context) =>
      restoreDrive(await googleApiForCaller(params, context), params)
  }),
  defineMethod({
    name: 'google.drive.trash',
    permission: 'workspace',
    share: 'not-shared',
    params: DriveTrashParams,
    handler: async (params, context) =>
      trashDrive(await googleApiForCaller(params, context), params)
  }),
  defineMethod({
    name: 'google.drive.copy',
    permission: 'workspace',
    share: 'not-shared',
    params: DriveCopyParams,
    handler: async (params, context) => copyDrive(await googleApiForCaller(params, context), params)
  }),
  defineMethod({
    name: 'google.drive.rename',
    permission: 'workspace',
    share: 'not-shared',
    params: DriveRenameParams,
    handler: async (params, context) =>
      renameDrive(await googleApiForCaller(params, context), params)
  })
] as const
