import { createContext } from 'react'
import type { BridgeRpcClient } from '../../mobile-web-shell/bridge/client-state/bridge-rpc-client-contract'

// The document's own bridge, kept apart from the per-computer clients the screens share with the app.
export const PageClientContext = createContext<BridgeRpcClient | null>(null)
