import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

/** Settings the runtime reads to pick, command and permission TUI and chat agents. */
export type RuntimeAgentLaunchSettings = Partial<
  Pick<
    GlobalSettings,
    | 'defaultTuiAgent'
    | 'disabledTuiAgents'
    | 'agentCmdOverrides'
    | 'agentLaunchChoices'
    | 'agentDefaultArgs'
    | 'agentDefaultEnv'
    | 'customAcpAgents'
    | 'defaultCustomAcpAgent'
    | 'agentPermissionDefault'
    | 'agentPermissionOverrides'
  >
>
