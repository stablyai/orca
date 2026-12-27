import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// Unregistered, tailwind-merge classifies custom theme tokens as colors and drops or fails to merge them.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ['2xs', '3xs', 'chat-code', 'settings-detail', 'settings-heading'],
      shadow: ['floating', 'notice'],
      spacing: [
        'card-gutter',
        'pane-card-gap',
        'tab-strip-gap',
        'tab-strip-inset',
        'pill',
        'pane-card-header'
      ]
    }
  }
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
