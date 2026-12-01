import { createContext } from 'react'

// The stack screen a Back claim belongs to; null outside the page's stack.
export const BackClaimScopeContext = createContext<string | null>(null)
