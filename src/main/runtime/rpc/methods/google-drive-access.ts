import { listDrivePermissions } from '../../../google/google-drive-access'
import { DrivePermissionsParams } from '../../../../shared/rpc-contract/google-drive-access-params'
import { defineMethod } from '../core'
import { googleApiForCaller } from '../google-caller-api'

export const GOOGLE_DRIVE_ACCESS_METHODS = [
  defineMethod({
    name: 'google.drive.permissions',
    permission: 'workspace',
    share: 'not-shared',
    params: DrivePermissionsParams,
    handler: async (params, context) =>
      listDrivePermissions(await googleApiForCaller(params, context), params)
  })
] as const
