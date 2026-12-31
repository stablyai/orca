import type { OrcaRuntimeService } from '../../orca-runtime'
import { runInAgentTab } from '../../browser/agent-tabs/agent-tab-call'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import type { RpcContext, RpcRequest } from '../core'

/** Keeps an agent's browser commands on its own tab; every other call runs as it came. */
export function dispatchInAgentTab(
  runtime: OrcaRuntimeService,
  request: RpcRequest,
  params: unknown,
  context: RpcContext,
  invoke: (params: unknown) => Promise<unknown>
): Promise<unknown> {
  if (
    !request.method.startsWith('browser.') ||
    !isAgentRpcCaller(context.caller) ||
    context.callerScope?.kind === 'bot-share'
  ) {
    return invoke(params)
  }
  const { agentOwnTabs, browserRpcRouting } = runtime.parts.browser
  const evidence = request.orchestrationCompatibilityEvidence
  const read = async (
    method: 'browser.tabShow' | 'browser.tabCurrent',
    target: { page?: string; worktree?: string },
    here: () => Promise<{ tab: Record<string, unknown> }>
  ): Promise<Record<string, unknown>> => {
    const bridged = await browserRpcRouting.routeToDesktopBridge(method, target, {
      ...context,
      ...(evidence ? { orchestrationCompatibilityEvidence: evidence } : {})
    })
    const result = bridged.handled ? bridged.result : await here()
    return isTabReply(result) ? result.tab : {}
  }
  return runInAgentTab(agentOwnTabs, {
    method: request.method,
    params,
    agent: agentKey(context, evidence),
    invoke,
    showTab: (target) => read('browser.tabShow', target, () => runtime.browserTabShow(target)),
    currentTab: (target) =>
      read('browser.tabCurrent', target, () => runtime.browserTabCurrent(target)),
    workspaceIdOf: (selector) => browserRpcRouting.workspaceIdOf(selector)
  })
}

/** Only this host's CLI names its chat or terminal; a paired device's agents share one identity. */
function agentKey(
  { caller }: RpcContext,
  evidence: RpcRequest['orchestrationCompatibilityEvidence']
): string | null {
  if (caller?.kind !== 'local-cli') {
    return null
  }
  if (evidence?.agentSessionId) {
    return `session:${evidence.agentSessionId}`
  }
  return evidence?.terminalHandle ? `terminal:${evidence.terminalHandle}` : null
}

function isTabReply(result: unknown): result is { tab: Record<string, unknown> } {
  return (
    typeof result === 'object' &&
    result !== null &&
    'tab' in result &&
    typeof result.tab === 'object' &&
    result.tab !== null
  )
}
