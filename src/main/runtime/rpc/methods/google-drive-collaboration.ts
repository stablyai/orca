import {
  listDriveRevisions,
  replyToDriveComment,
  resolveDriveComment
} from '../../../google/google-drive-collaboration'
import {
  DriveReplyParams,
  DriveResolveParams,
  DriveRevisionsParams
} from '../../../../shared/rpc-contract/google-drive-collaboration-params'
import { defineMethod } from '../core'
import { attributedGoogleText, googleApiForCaller, googleWriteAskedBy } from '../google-caller-api'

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
  }),
  defineMethod({
    name: 'google.drive.resolve',
    permission: 'workspace',
    share: 'not-shared',
    params: DriveResolveParams,
    handler: async (params, context) =>
      resolveDriveComment(await googleApiForCaller(params, context), {
        ...params,
        askedBy: await googleWriteAskedBy(params, context)
      })
  }),
  defineMethod({
    name: 'google.drive.revisions',
    permission: 'workspace',
    share: 'not-shared',
    params: DriveRevisionsParams,
    handler: async (params, context) =>
      listDriveRevisions(await googleApiForCaller(params, context), params)
  })
] as const
