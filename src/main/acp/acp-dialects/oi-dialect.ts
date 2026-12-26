import type { AcpDialect } from './acp-dialect'

// `oi rpc` speaks ACP v1 as documented: session modes and config options, request-permission approvals
// with diffs, and JSON-RPC errors for failed turns. Nothing about its updates needs remapping.
export const OI_ACP_DIALECT: AcpDialect = {}
