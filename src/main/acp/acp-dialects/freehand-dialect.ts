import type { AcpDialect } from './acp-dialect'

// `freehand acp` is plain ACP v1: no session modes or config options, and no permission requests.
// A busy session and an unconfigured sign-in both come back as -32000 JSON-RPC errors.
export const FREEHAND_ACP_DIALECT: AcpDialect = {
  promptBusy: (error) =>
    error.code === -32000 && /already running in this session/i.test(error.message),
  authenticationRequired: (error) =>
    error.code === -32000 && /^Authentication required\b/i.test(error.message)
}
