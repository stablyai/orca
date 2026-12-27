import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { translate } from '../../../i18n/mobile-i18n'
import { useAccessibilityAnnouncer } from '../../../platform/accessibility/accessibility-announcer'
import type { ReviewNoteAnnouncement } from './mobile-review-comment-state'

// Clear the hidden live-region text after it has been read so TalkBack cannot swipe onto it later.
const NOTE_ANNOUNCEMENT_CLEAR_MS = 1500

export function useReviewNoteAnnouncement(
  activeSessionTabIdRef: RefObject<string | null>,
  showToast: (message: string) => void
) {
  const announce = useAccessibilityAnnouncer()
  const nextIdRef = useRef(0)
  const [noteAnnouncement, setNoteAnnouncement] = useState<ReviewNoteAnnouncement | null>(null)

  useEffect(() => {
    if (!noteAnnouncement) {
      return undefined
    }
    const timer = setTimeout(() => setNoteAnnouncement(null), NOTE_ANNOUNCEMENT_CLEAR_MS)
    return () => clearTimeout(timer)
  }, [noteAnnouncement])

  const announceNoteAdded = useCallback(
    (sourceTab: string | null, isActive: () => boolean) => {
      const message = translate('session.useDiffComments.noteAdded', 'Note added')
      if (!isActive() || sourceTab !== activeSessionTabIdRef.current) {
        showToast(message)
        return
      }
      void announce(message).then((spoken) => {
        if (spoken) {
          return
        }
        if (isActive() && activeSessionTabIdRef.current === sourceTab) {
          nextIdRef.current += 1
          setNoteAnnouncement({ id: nextIdRef.current, text: message })
        } else {
          showToast(message)
        }
      })
    },
    [activeSessionTabIdRef, announce, showToast]
  )

  return { noteAnnouncement, announceNoteAdded }
}
