import {
  isTuiAgent,
  TUI_AGENT_CONFIG
} from '../../../../../../shared/agent-launch/catalog/tui-agent-config'

export function agentUsesWindowsConptyCsiURouting(agent: string | null | undefined): boolean {
  if (!isTuiAgent(agent)) {
    return false
  }
  const config = TUI_AGENT_CONFIG[agent]
  return config.ctrlEnterEncoding === 'csi-u' || config.windowsShiftEnterEncoding === 'csi-u'
}

export function shouldSkipVisibleForegroundSamplingForLiveHook(args: {
  forceRoutingConfirmation: boolean
  hasLiveHookAgentIcon: boolean
  hookAgent: string | null | undefined
  isLocalWindowsConpty: boolean
}): boolean {
  if (args.forceRoutingConfirmation || !args.hasLiveHookAgentIcon) {
    return false
  }
  // Hooks cannot grant CSI-u routing authority; on local Windows ConPTY confirm the foreground process once.
  return !(args.isLocalWindowsConpty && agentUsesWindowsConptyCsiURouting(args.hookAgent))
}
