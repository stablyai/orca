import { RESET_GRAPHIC_RENDITION } from '#shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'

// Reset the serializer's pen and hyperlink before appending other content.
export const NORMAL_BUFFER_SEAM = `${RESET_GRAPHIC_RENDITION}\x1b]8;;\x1b\\`
