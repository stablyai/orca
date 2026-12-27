import { webContents } from 'electron'
import {
  DOC_PREVIEW_LOAD_FAILURE_CHANNEL,
  type DocPreviewFailure
} from '../../../shared/document-preview/doc-preview-scheme'
import { sendToSenderWindow } from '../../window/app-window-routing'
import { getDocPreviewGrantOwnerWebContentsId } from './doc-preview-grant-owners'

// The shell cannot inspect guest HTTP status; push failures to the window that minted the grant.
export function publishDocPreviewFailure(failure: DocPreviewFailure): void {
  const ownerId = getDocPreviewGrantOwnerWebContentsId(failure.grantId)
  const owner = ownerId === undefined ? undefined : webContents.fromId(ownerId)
  if (owner) {
    sendToSenderWindow(owner, DOC_PREVIEW_LOAD_FAILURE_CHANNEL, failure)
  }
}
