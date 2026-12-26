import type { HandlerContext } from '../../dispatch/dispatch'
import { RuntimeClientError } from '../../runtime/connection/types'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { PLUGIN_OPEN_FOCUS_RUNTIME_CAPABILITY } from '../../../shared/plugins/view/plugin-open-focus-capability'

/** `plugin open --focus`, refused before anything opens where it would be dropped. */
export async function pluginOpenFocusFlag(ctx: HandlerContext, editor: boolean): Promise<boolean> {
  if (!ctx.flags.has('focus')) {
    return false
  }
  if (editor) {
    throw new RuntimeClientError('invalid_argument', '--focus is for a panel, not --editor.')
  }
  // An older Orca would show the panel and drop `focus`.
  const status = await ctx.client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(PLUGIN_OPEN_FOCUS_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'This Orca cannot give a panel the keyboard; open it without --focus, or update Orca.'
    )
  }
  return true
}
