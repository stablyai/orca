import { createContext } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

/**
 * The chat's host connection. Read aloud's calls go through it to the paired computer, which
 * answers them even for a chat on another server.
 */
export const MobileReadAloudClientContext = createContext<RpcClient | null>(null)
