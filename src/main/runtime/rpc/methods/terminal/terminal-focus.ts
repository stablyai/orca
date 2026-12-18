import type { z } from 'zod'
import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import {
  isReopenedChatTabId,
  isStructuredAgentSessionHostTabId,
  structuredAgentSessionHostTabId
} from '../../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import { structuredAgentSessionIdOfTab } from '../../../../../shared/agent-session/view/structured-agent-session-tab'
import {
  navigationTargetsHost,
  resolveRuntimeNavigationTarget
} from '../../../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { TerminalFocus } from '../../../../../shared/rpc-contract/terminal/terminal-unary-params'
import type { RuntimeTerminalFocus } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RpcContext } from '../../core'
import { installedStructuredSessionHost } from '../structured-sessions/creation/structured-agent-session-gate'

/** A local `terminal switch` can name an open chat tab, never a closed chat or a paired host's tab. */
function focusLocalChatTab(context: RpcContext, handle: string): RuntimeTerminalFocus | null {
  const sessionId = isStructuredAgentSessionHostTabId(handle)
    ? handle.slice(structuredAgentSessionHostTabId('').length)
    : structuredAgentSessionIdOfTab(handle)
  if (
    !sessionId ||
    !isOrcaSessionId(sessionId) ||
    context.caller?.kind !== 'local-cli' ||
    context.clientKind !== undefined ||
    context.plugin ||
    (context.callerScope && context.callerScope.kind !== 'owner')
  ) {
    return null
  }
  const host = installedStructuredSessionHost(context, sessionId)
  const current = host?.getSessionTabId(sessionId)
  // A reopened chat has a new tab identity. Never redirect an old switch request to it.
  if (!current || isReopenedChatTabId(current) || !host?.isSessionTabVisible(sessionId)) {
    return null
  }
  const { runtime } = context
  let tab
  try {
    tab = runtime.currentLocalStructuredSessionPresentation(sessionId)
  } catch {
    // A missing conversation or nonlocal workspace cannot prove a local switch target.
    return null
  }
  if (tab?.tabId !== structuredAgentSessionHostTabId(sessionId)) {
    return null
  }
  if (!runtime.isAuthoritativeWindowLive(null)) {
    return { handle, ...tab, navigated: false }
  }
  // A request, not a renderer acknowledgement. Do not claim navigated: true.
  runtime.focusLaunchedChatInHostWindow(tab.worktreeId, sessionId)
  return { handle, ...tab }
}

export async function terminalFocus(
  params: z.infer<typeof TerminalFocus>,
  context: RpcContext
): Promise<{ focus: RuntimeTerminalFocus }> {
  if (params.navigation === 'host' && params.expectedIncarnationId === undefined) {
    const chat = focusLocalChatTab(context, params.terminal)
    if (chat) {
      return { focus: chat }
    }
  }
  const { runtime, clientKind } = context
  return {
    focus: await runtime.focusTerminal(params.terminal, {
      navigateHost: navigationTargetsHost(
        resolveRuntimeNavigationTarget({ navigation: params.navigation, clientKind })
      )
    })
  }
}
