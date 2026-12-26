import type { AcpDialect } from './acp-dialect'

// `freehand acp` is plain ACP v1: no session modes or config options, and no permission requests.
// A busy session, a busy saved session and an unconfigured sign-in come back as -32000 JSON-RPC errors.
const FREEHAND_RUNNING =
  /running in this session|running in another Freehand process|Cannot load a session while a prompt is running|Session is busy or unavailable/i

export const FREEHAND_ACP_DIALECT: AcpDialect = {
  promptBusy: (error) => error.code === -32000 && FREEHAND_RUNNING.test(error.message),
  // session/load refuses a session another process holds or one mid-prompt; keep the saved session for a retry.
  reopenRefusedKeepSession: (error) =>
    error.code === -32000 && FREEHAND_RUNNING.test(error.message),
  // Busy refusals share -32000 with the sign-in refusal, and must not be read as a sign-out.
  nonAuthServerError: (error) => error.code === -32000 && FREEHAND_RUNNING.test(error.message),
  authenticationRequired: (error) =>
    error.code === -32000 && /^Authentication required\b/i.test(error.message)
}
