import { createContext } from 'react'

const NONE: readonly string[] = []

/** Ids of the composer controls that gave way for width and now belong in their host's own menu. */
export const NativeChatFoldedControlsContext = createContext<readonly string[]>(NONE)
