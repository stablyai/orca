import { AgentEnvironmentRows } from '../../../agent/launch-settings/AgentEnvironmentRows'
import type { AgentLaunchSettingsMutation } from '../../../../../../shared/agent-launch/choices/agent-launch-settings'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
export function HostAgentEnvironmentEditor({
  agent,
  names,
  mutate
}: {
  agent: TuiAgent
  names: readonly string[]
  mutate: (mutation: AgentLaunchSettingsMutation) => Promise<void>
}): React.JSX.Element {
  return (
    <AgentEnvironmentRows
      names={names}
      save={(_, name, value) => mutate({ type: 'environment-set', agent, name, value })}
      remove={(name) => mutate({ type: 'environment-remove', agent, name })}
    />
  )
}
