import { useEffect, useRef } from 'react'
import { useMediaPicker } from '../platform/media-picking/media-picker'
import type { PickedMobileFile } from '../platform/media-picking/media-picker-contract'

export type IncomingShareClaimTarget = {
  /** Uploads can start now, so a share is not taken while the chat still connects. */
  readonly canAttach: boolean
  readonly appendText: (text: string) => void
  readonly attachFiles: (picked: () => AsyncIterable<PickedMobileFile>) => Promise<void>
}

/** The chat the user opened for a share from another app takes it once its composer can upload,
 *  as an unsent draft: shared text joins the composer and files upload as if picked with +. */
export function useIncomingShareClaim(target: IncomingShareClaimTarget): void {
  const { takeIncomingShare } = useMediaPicker()
  const targetRef = useRef(target)
  targetRef.current = target
  const asked = useRef(false)
  useEffect(() => {
    if (!takeIncomingShare || !target.canAttach || asked.current) {
      return
    }
    asked.current = true
    void takeIncomingShare()
      .then((share) => {
        if (!share) {
          return
        }
        if (share.text.length > 0) {
          targetRef.current.appendText(share.text)
        }
        return share.files ? targetRef.current.attachFiles(share.files) : undefined
      })
      .catch((error: unknown) => {
        console.warn('[incoming-share] the shared items could not be added', error)
      })
  }, [takeIncomingShare, target.canAttach])
}
