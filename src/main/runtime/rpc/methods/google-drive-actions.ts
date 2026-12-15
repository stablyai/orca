import { renameDrive } from '../../../google/google-drive-actions'
import { DriveRenameParams } from '../../../../shared/rpc-contract/google-drive-actions-params'
import { defineMethod } from '../core'
import { googleApiForCaller } from '../google-caller-api'

export const GOOGLE_DRIVE_ACTION_METHODS = [
  defineMethod({
    name: 'google.drive.rename',
    permission: 'workspace',
    share: 'not-shared',
    params: DriveRenameParams,
    handler: async (params, context) =>
      renameDrive(await googleApiForCaller(params, context), params)
  })
] as const
