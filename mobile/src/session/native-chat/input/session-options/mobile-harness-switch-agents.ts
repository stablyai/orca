import { mobileTuiAgentLabel } from '../../../../agents/mobile-tui-agents'
import { newTabAgentOptionsFrom } from '../../../agent-launch/mobile-new-tab-agent-loader'
import type { OpenCodeDuplicateInstall } from '../../../../../../src/shared/agent-launch/picker/opencode-duplicate-picker'

export type MobileHarnessSwitchAgentOption = { agent: string; label: string }

export function harnessSwitchAgentOptions(args: {
  registered: readonly { agent: string }[] | null | undefined
  detectedAgents: readonly unknown[] | null | undefined
  settings: unknown
  openCodeDuplicate: OpenCodeDuplicateInstall
  activeAgent: string | null | undefined
  selectedAgent: string | null | undefined
}): MobileHarnessSwitchAgentOption[] {
  const rows: MobileHarnessSwitchAgentOption[] = []
  const seen = new Set<string>()
  const add = (agent: string, label?: string) => {
    if (agent && !seen.has(agent)) {
      seen.add(agent)
      rows.push({ agent, label: label ?? mobileTuiAgentLabel(agent) })
    }
  }
  if (args.registered && args.detectedAgents && args.settings) {
    const chatAgents = new Set(args.registered.map((row) => row.agent))
    const openCodePreferred =
      args.activeAgent === 'opencode' || args.activeAgent === 'opencode2'
        ? args.activeAgent
        : args.selectedAgent === 'opencode' || args.selectedAgent === 'opencode2'
          ? args.selectedAgent
          : undefined
    const options = newTabAgentOptionsFrom(
      args.settings,
      [...args.detectedAgents],
      args.openCodeDuplicate,
      openCodePreferred
    )
    for (const opt of options) {
      if (chatAgents.has(opt.agent)) {
        add(opt.agent, opt.label)
      }
    }
  }
  if (args.activeAgent && !seen.has(args.activeAgent)) {
    rows.unshift({ agent: args.activeAgent, label: mobileTuiAgentLabel(args.activeAgent) })
    seen.add(args.activeAgent)
  }
  if (args.selectedAgent) {
    add(args.selectedAgent)
  }
  return rows
}
