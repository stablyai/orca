import type { AcpDialect } from './acp-dialect'

// CodeM's ACP answers session/set_model and session/set_config_option with -32601, and its
// session/new reports no models or config options, so a picked model applies only on the launch
// line. Marking the write required makes a send that names another model fail visibly instead of
// running on whatever the process started with (a resumed chat omits --model by design).
export const CODEM_ACP_DIALECT: AcpDialect = {
  requiresModelWrite: true
}
