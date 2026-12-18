import type {
  DrivePermissionsView,
  DrivePermissionWriteView
} from '../../shared/google/google-drive-access-types'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import { printResult } from '../output/command-result-output'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import { untrustedContent } from '../../shared/quoted-text-fence'
import { capToolOutput } from '../../shared/tool-output-limits'
import { formatDriveWrite } from './google-files-format'
import { pageFlags } from './google-read-format'
import { callGoogle, googleCallParams } from './google-call'

function formatPermissions(view: DrivePermissionsView, limit?: number, server?: string) {
  return [
    capToolOutput(
      [
        `${view.permissions.length} permissions for file ${view.file.id} as ${view.account}.`,
        untrustedContent(
          'Drive permissions',
          JSON.stringify({ name: view.file.name, permissions: view.permissions }, null, 2)
        )
      ].join('\n'),
      'Pass --limit for fewer.'
    ),
    ...(view.nextPageToken
      ? [
          `Next page: ${resolveInvokedCliCommand()} drive permissions ${quoteCliCommandArgument(view.ref)} ${pageFlags(view.nextPageToken, view.account, limit, server)}`
        ]
      : [])
  ].join('\n')
}

export const GOOGLE_DRIVE_ACCESS_HANDLERS: Record<string, CommandHandler> = {
  'drive permission-role': async ({ flags, client, json }) => {
    const result = await callGoogle<DrivePermissionWriteView>(
      client,
      'google.drive.permissionRole',
      {
        ...googleCallParams(flags),
        ref: getRequiredStringFlag(flags, 'ref'),
        permission: getRequiredStringFlag(flags, 'permission'),
        role: getRequiredStringFlag(flags, 'role')
      }
    )
    printResult(result, json, (view) =>
      [
        formatDriveWrite(view),
        untrustedContent('updated permission', JSON.stringify(view.permission, null, 2))
      ].join('\n')
    )
  },
  'drive revoke': async ({ flags, client, json }) => {
    const result = await callGoogle<DrivePermissionWriteView>(client, 'google.drive.revoke', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      permission: getRequiredStringFlag(flags, 'permission')
    })
    printResult(result, json, (view) =>
      [
        formatDriveWrite(view),
        untrustedContent('revoked permission', JSON.stringify(view.permission, null, 2))
      ].join('\n')
    )
  },
  'drive permissions': async ({ flags, client, json }) => {
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const result = await callGoogle<DrivePermissionsView>(client, 'google.drive.permissions', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      pageToken: getPresentStringFlag(flags, 'page'),
      limit
    })
    printResult(result, json, (view) => formatPermissions(view, limit, followUpServerFlag(flags)))
  }
}
