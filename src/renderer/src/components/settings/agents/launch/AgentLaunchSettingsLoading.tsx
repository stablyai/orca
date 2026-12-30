import { AgentLaunchDefaultsGroup } from './AgentLaunchDefaultsGroup'
import { DefaultAgentSetting } from './DefaultAgentSetting'
import { AllAgentsPermissionSetting } from '../permissions/AllAgentsPermissionSetting'

export function AgentLaunchSettingsLoading(): React.JSX.Element {
  return (
    <fieldset data-agent-settings-state="pending" disabled className="min-w-0 space-y-10">
      <AgentLaunchDefaultsGroup
        defaultAgent={<DefaultAgentSetting value={null} loading agents={[]} onChange={() => {}} />}
        permissions={
          <AllAgentsPermissionSetting
            choice={null}
            withoutAutoChoice={null}
            onChange={() => {}}
            onChangeWithoutAuto={() => {}}
          />
        }
      />
    </fieldset>
  )
}
