import { defineMethod, notShared } from '../../core'
import { guardedBrowserEvalUnsupported } from '../../../../browser/browser-error'
import { EvalAtOrigin } from '#shared/rpc-contract/browser/browser-params'

export const BROWSER_EVAL_AT_ORIGIN = defineMethod({
  name: 'browser.evalAtOrigin',
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: EvalAtOrigin,
  handler: async (params, { runtime, caller, signal, plugin }) => {
    if (caller?.kind !== 'local-cli' || plugin) {
      throw guardedBrowserEvalUnsupported()
    }
    const bridge = await runtime.parts.browser.ensureAgentBrowserBridge()
    if (!bridge) {
      throw guardedBrowserEvalUnsupported()
    }
    return bridge.evaluateAtOrigin(params, signal)
  }
})
