import { createLucideIcon, type IconNode } from 'lucide-react'
import { BOT_EYES_PATH, BOT_FACE_PATH } from '../../../../shared/bots/avatars/bot-face-glyph'

const FACE: IconNode = [
  ['path', { d: BOT_FACE_PATH, key: 'face' }],
  ['path', { d: BOT_EYES_PATH, fill: 'currentColor', stroke: 'none', key: 'eyes' }]
]

/** A bot's mark. A coding agent keeps Lucide's robot. */
export const BotFaceIcon = createLucideIcon('bot-face', FACE)

/** The mark struck through, for a bot that is gone. */
export const BotFaceOffIcon = createLucideIcon('bot-face-off', [
  ...FACE,
  ['path', { d: 'M22 22 2 2', key: 'slash' }]
])
