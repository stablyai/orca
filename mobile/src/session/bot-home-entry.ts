import { createContext } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'

export type BotHomeRead = { client: RpcClient; worktreeId: string; response: RpcResponse }

export const BotHomeEntry = createContext<{ intent?: string; read?: BotHomeRead } | null>(null)
