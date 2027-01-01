import type { CustomCliAgentRowInput } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import { getAgentLaunchExecutableName } from '#shared/agent-launch/startup/agent-command-line-intent'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { AgentIcon } from './AgentIcon'
import { AgentLetterIcon } from './agent-icon-glyphs'

/** Several profiles can run the same executable. The pane's launch identifies the selected one. */
export function useCustomCliLaunchIdentity(
  paneKey: string | null,
  agent: string | null | undefined
) {
  return useAppStoreEntry('agentLaunchConfigByPaneKey', paneKey, (entry) => {
    const custom = entry?.identity.customCliAgent
    if (!custom || !agent || agent === custom.agent) {
      return custom
    }
    // A POSIX launch leaves ~/ outside the quoted executable so the shell expands it.
    const command = entry.launchConfig.agentCommand
    const executable = getAgentLaunchExecutableName(
      command?.startsWith("~/'") ? command.slice(2) : command
    )
    return executable === agent ? custom : undefined
  })
}

export function CustomCliIcon(custom: CustomCliAgentRowInput) {
  // A missing logo must not fall through to a desktop agent with the same ID.
  const label = custom.displayName || custom.agent
  return custom.icon ? (
    <AgentIcon agent={custom.agent} label={label} icon={custom.icon} size={12} />
  ) : (
    <AgentLetterIcon letter={(Array.from(label)[0] ?? '?').toUpperCase()} size={12} />
  )
}
