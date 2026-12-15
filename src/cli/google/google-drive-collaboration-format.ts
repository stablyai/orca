import type {
  DriveCommentWriteView,
  DriveRevisionsView
} from '../../shared/google/google-drive-collaboration-types'
import { inlineUntrusted, untrustedContent } from '../../shared/quoted-text-fence'
import { capToolOutput } from '../../shared/tool-output-limits'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import { formatWhenWithYear, pageFlags } from './google-read-format'

export function formatDriveCommentWrite(view: DriveCommentWriteView): string {
  return `${view.done} on file ${inlineUntrusted(view.fileId)}; comment ${inlineUntrusted(view.commentId)}, reply ${inlineUntrusted(view.replyId)} (${view.account}).`
}

export function formatDriveRevisions(
  view: DriveRevisionsView,
  limit?: number,
  serverFlag?: string
): string {
  const rows = view.revisions.map((revision) =>
    [
      revision.id,
      ...(revision.modifiedAt !== undefined ? [formatWhenWithYear(revision.modifiedAt)] : []),
      ...(revision.originalFilename ? [revision.originalFilename] : []),
      ...(revision.mimeType ? [revision.mimeType] : []),
      ...(revision.size !== undefined ? [`${revision.size} bytes`] : []),
      ...(revision.modifiedBy ? [`by ${revision.modifiedBy}`] : []),
      ...(revision.keepForever ? ['kept forever'] : [])
    ].join(' · ')
  )
  return [
    capToolOutput(
      [
        `${view.revisions.length} revision${view.revisions.length === 1 ? '' : 's'} for file ${inlineUntrusted(view.fileId)} (${view.account}).`,
        ...(rows.length ? [untrustedContent('revisions as Drive lists them', rows.join('\n'))] : [])
      ].join('\n'),
      'Pass --limit for fewer.'
    ),
    'Google may omit older Docs, Sheets and Slides revisions from this history.',
    ...(view.nextPageToken
      ? [
          `Next page: ${resolveInvokedCliCommand()} drive revisions ${quoteCliCommandArgument(view.ref)} ${pageFlags(view.nextPageToken, view.account, limit, serverFlag)}`
        ]
      : [])
  ].join('\n')
}
