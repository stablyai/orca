import { createContext } from 'react'

/** Closes the image preview around a toolbar control; null outside a preview or while it is busy. */
export const ImagePreviewEscapeContext = createContext<(() => void) | null>(null)
