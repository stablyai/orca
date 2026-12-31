import { createContext, type RefObject } from 'react'

export const ChatFindAction = createContext<RefObject<(() => void) | null> | null>(null)
