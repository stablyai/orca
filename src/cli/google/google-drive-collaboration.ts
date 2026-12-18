import type {
  DriveCommentWriteView,
  DriveRevisionsView
} from '../../shared/google/google-drive-collaboration-types'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import {
  getOptionalPositiveIntegerFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { callGoogle, googleCallParams } from './google-call'
import { formatDriveCommentWrite, formatDriveRevisions } from './google-drive-collaboration-format'
import { followUpServerFlag } from '../hosts/remote-server-selection'

export const GOOGLE_DRIVE_COLLABORATION_HANDLERS: Record<string, CommandHandler> = {
  'drive reply': async ({ flags, client, json, cwd }) => {
    const result = await callGoogle<DriveCommentWriteView>(client, 'google.drive.reply', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      commentId: getRequiredStringFlag(flags, 'comment-id'),
      text: (await readTextOrFileFlag(flags, cwd, 'body', true)) ?? ''
    })
    printResult(result, json, formatDriveCommentWrite)
  },
  'drive resolve': async ({ flags, client, json }) => {
    const result = await callGoogle<DriveCommentWriteView>(client, 'google.drive.resolve', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      commentId: getRequiredStringFlag(flags, 'comment-id')
    })
    printResult(result, json, formatDriveCommentWrite)
  },
  'drive revisions': async ({ flags, client, json }) => {
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const result = await callGoogle<DriveRevisionsView>(client, 'google.drive.revisions', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      pageToken: getPresentStringFlag(flags, 'page'),
      limit
    })
    printResult(result, json, (view) =>
      formatDriveRevisions(view, limit, followUpServerFlag(flags))
    )
  }
}
