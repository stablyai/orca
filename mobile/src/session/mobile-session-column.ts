import { createContext, type RefObject } from 'react'
import type { HostInstance } from 'react-native'

// The session's own column, tab content and dock, without the panel docked beside it or a sheet over it.
export const MobileSessionColumnContext = createContext<RefObject<HostInstance | null>>({
  current: null
})
