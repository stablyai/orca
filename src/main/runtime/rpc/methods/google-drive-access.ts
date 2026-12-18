import {
  listDrivePermissions,
  revokeDrivePermission,
  setDrivePermissionRole
} from '../../../google/google-drive-access'
import {
  DrivePermissionsParams,
  DriveRevokeParams,
  DrivePermissionRoleParams
} from '../../../../shared/rpc-contract/google-drive-access-params'
import { defineMethod } from '../core'
import { googleApiForCaller } from '../google-caller-api'

export const GOOGLE_DRIVE_ACCESS_METHODS = [
  defineMethod({
    name: 'google.drive.permissionRole',
    permission: 'workspace',
    share: 'not-shared',
    params: DrivePermissionRoleParams,
    handler: async (params, context) =>
      setDrivePermissionRole(await googleApiForCaller(params, context), params)
  }),
  defineMethod({
    name: 'google.drive.revoke',
    permission: 'workspace',
    share: 'not-shared',
    params: DriveRevokeParams,
    handler: async (params, context) =>
      revokeDrivePermission(await googleApiForCaller(params, context), params)
  }),
  defineMethod({
    name: 'google.drive.permissions',
    permission: 'workspace',
    share: 'not-shared',
    params: DrivePermissionsParams,
    handler: async (params, context) =>
      listDrivePermissions(await googleApiForCaller(params, context), params)
  })
] as const
