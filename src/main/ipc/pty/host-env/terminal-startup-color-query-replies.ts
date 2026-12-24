import { parsePtyStartupIngressIntent } from '../../../../shared/terminal/pty/ingress/pty-startup-ingress-intent'
import { normalizeColorQueryReplyColors } from '../../../../shared/terminal/pty/ingress/pty-owner-color-query-colors'
import { recognizeAgentLaunchCommand } from '../../../../shared/agent-launch/startup/agent-command-line-intent'
import {
  agentSuppressesOscColorQueryReplies,
  isTuiAgent
} from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { agentKindSchema } from '../../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { SleepingAgentLaunchConfig } from '../../../../shared/agent-session/lifecycle/agent-session-resume'

function isAgentLaunch(args: {
  launchAgent?: unknown
  telemetry?: { agent_kind?: unknown } | undefined
  command?: string
  launchConfig?: SleepingAgentLaunchConfig
}): boolean {
  if (isTuiAgent(args.launchAgent)) {
    return true
  }
  const agentKindParse =
    args.telemetry?.agent_kind !== undefined
      ? agentKindSchema.safeParse(args.telemetry.agent_kind)
      : null
  if (agentKindParse?.success && agentKindParse.data !== 'other') {
    return true
  }
  const command = args.launchConfig?.agentCommand?.trim() || args.command?.trim() || ''
  return recognizeAgentLaunchCommand(command) !== null
}

// jcode and agy paint early OSC 10/11 replies as composer text (#12112, #51192).
export function agentSkipsStartupOscColorQueryReplies(args: {
  launchAgent?: unknown
  telemetry?: { agent_kind?: unknown } | undefined
  command?: string
  launchConfig?: SleepingAgentLaunchConfig
}): boolean {
  if ([args.launchAgent, args.telemetry?.agent_kind].some(agentSuppressesOscColorQueryReplies)) {
    return true
  }
  const command = args.launchConfig?.agentCommand?.trim() || args.command?.trim() || ''
  return agentSuppressesOscColorQueryReplies(recognizeAgentLaunchCommand(command)?.agent)
}

export function getStartupTerminalIngressIntent(args: {
  launchAgent?: unknown
  telemetry?: { agent_kind?: unknown } | undefined
  command?: string
  launchConfig?: SleepingAgentLaunchConfig
  terminalColorQueryReplies?: unknown
  launcherColorQueryReplies?: unknown
  launcherViewAttributes?: unknown
  launcherColorKey?: string
  terminalKittyKeyboardProtocol?: boolean
}) {
  const skipColors = agentSkipsStartupOscColorQueryReplies(args)
  // Seed every PTY: agents launched later from plain shells can also query before viewer colors arrive.
  const colors = skipColors
    ? {}
    : (normalizeColorQueryReplyColors(args.terminalColorQueryReplies) ?? {})
  const launcherColors = skipColors
    ? null
    : normalizeColorQueryReplyColors(args.launcherColorQueryReplies)
  return parsePtyStartupIngressIntent({
    kittyKeyboardProtocol: args.terminalKittyKeyboardProtocol === true && isAgentLaunch(args),
    ...(skipColors ? { suppressColorQueryReplies: true } : {}),
    colors,
    ...(launcherColors
      ? {
          launcherColors,
          launcherAttributes: args.launcherViewAttributes,
          launcherKey: args.launcherColorKey
        }
      : {}),
    deadlineMs: 5_000
  })
}
