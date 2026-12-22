import type React from 'react'
import { BOT_EYES_PATH, BOT_FACE_PATH } from '../../../../shared/bots/bot-face-glyph'

/** A bot's mark, cropped to the face so it fills its box. */
export function BotFaceIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg viewBox="28 28 200 200" fill="none" aria-hidden className={className}>
      <path d={BOT_FACE_PATH} stroke="currentColor" strokeWidth={16} />
      <path d={BOT_EYES_PATH} fill="currentColor" />
    </svg>
  )
}
