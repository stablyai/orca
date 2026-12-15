import { replyToDriveComment } from '../../../google/google-drive-collaboration'
import { DriveReplyParams } from '../../../../shared/rpc-contract/google-drive-collaboration-params'
import { defineMethod } from '../core'
import { attributedGoogleText, googleApiForCaller } from '../google-caller-api'

export const GOOGLE_DRIVE_COLLABORATION_METHODS = [
  defineMethod({
    name: 'google.drive.reply',
    permission: 'workspace',
    share: 'not-shared',
    params: DriveReplyParams,
    handler: async (params, context) =>
      replyToDriveComment(await googleApiForCaller(params, context), {
        ...params,
        text: (await attributedGoogleText(params.text, params, context)) ?? params.text
      })
  })
] as const
