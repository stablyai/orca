import { useEffect, useLayoutEffect, useRef } from 'react'
import { errorMessage } from '../../../src/shared/errors/error-message'
import { UploadUnconfirmedError } from '../files/explorer/mobile-file-explorer-upload'
import { translate } from '../i18n/mobile-i18n'
import { useMediaPicker } from '../platform/media-picking/media-picker'
import type {
  PickedMobileFile,
  PickedMobileImage,
  SharedMobileContent
} from '../platform/media-picking/media-picker-contract'

// The draft on screen when the claim starts; it stays the destination if the user switches chats.
export type IncomingShareDraft = {
  readonly isOpen: () => boolean
  // False once the draft's chat was closed.
  readonly append: (text: string) => boolean
}

export type IncomingShareClaimTarget = {
  // A chat composer for the open tab is on screen.
  readonly composerVisible: boolean
  // Uploads can start now, so attachments are not dropped while the session connects.
  readonly canAttach: boolean
  readonly acceptsImages: boolean
  readonly openDraft: () => IncomingShareDraft
  readonly attachImages: (picked: AsyncIterable<PickedMobileImage>) => Promise<void>
  // Writes a document into the workspace and resolves its workspace-relative path.
  readonly saveDocument: (file: PickedMobileFile) => Promise<string>
  // The `@` mention of a workspace path, as the chat's agent resolves it.
  readonly fileReference: (relativePath: string) => string
  readonly showToast: (message: string) => void
}

// Documents live in the project, so the agent and later sessions find them by a stable path.
async function saveSharedDocuments(
  files: AsyncIterable<PickedMobileFile>,
  target: IncomingShareClaimTarget,
  draft: IncomingShareDraft
): Promise<void> {
  try {
    for await (const file of files) {
      try {
        const path = await target.saveDocument(file)
        if (!draft.append(target.fileReference(path))) {
          target.showToast(
            translate('share.claim.savedWithoutChat', 'Chat closed. Saved as {{path}}', { path })
          )
        }
      } catch (error) {
        target.showToast(
          error instanceof UploadUnconfirmedError
            ? translate(
                'files.fileExplorerUpload.unconfirmed',
                "Couldn't confirm the upload. Check the folder."
              )
            : translate('share.claim.saveFailed', "Couldn't save {{name}} to the workspace", {
                name: file.name
              })
        )
      }
    }
  } catch (error) {
    target.showToast(errorMessage(error))
  }
}

// Shared content lands as an ordinary unsent draft through the composer's own text and upload paths.
async function applyIncomingShare(
  share: SharedMobileContent,
  target: IncomingShareClaimTarget,
  draft: IncomingShareDraft
): Promise<void> {
  if (!draft.isOpen()) {
    target.showToast(
      translate('share.claim.chatClosed', 'The chat closed before the share was added')
    )
    return
  }
  if (share.text.length > 0) {
    draft.append(share.text)
  }
  if (share.skipped > 0) {
    target.showToast(
      translate('share.claim.unsupportedFiles', "This session can't take some of the shared files")
    )
  }
  await Promise.allSettled([
    share.images ? target.attachImages(share.images) : null,
    share.files ? saveSharedDocuments(share.files, target, draft) : null
  ])
}

// A chat composer that opens ready takes the pending share once. One already open when a share
// arrives does not ask again; Home opens instead so the user picks where it goes.
export function useMobileIncomingShareClaim(target: IncomingShareClaimTarget): void {
  const { takeShare } = useMediaPicker()
  const targetRef = useRef(target)
  useLayoutEffect(() => {
    targetRef.current = target
  }, [target])
  const ready = target.composerVisible && target.canAttach
  useEffect(() => {
    if (!ready) {
      return
    }
    const claimed = targetRef.current
    const draft = claimed.openDraft()
    void takeShare({ images: claimed.acceptsImages, files: true })
      .then(async (share) => {
        if (share) {
          await applyIncomingShare(share, claimed, draft).finally(share.release)
        }
      })
      .catch(() => {
        claimed.showToast(translate('chat.useImageUpload.attachFailed', 'Attach failed'))
      })
  }, [ready, takeShare])
}
