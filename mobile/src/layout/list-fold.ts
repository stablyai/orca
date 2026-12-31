import { createContext } from 'react'

/** Folds the list away and back while a screen stands beside it. */
export type ListFold = { folded: boolean; toggle: () => void }

/** Null where the list can't fold: with nothing beside it, or on its own. */
export const ListFoldContext = createContext<ListFold | null>(null)

/** For the screen beside the list: folds it away for a panel that needs the room; null while there is room, or none to win. */
export const MakeRoomContext = createContext<(() => void) | null>(null)
