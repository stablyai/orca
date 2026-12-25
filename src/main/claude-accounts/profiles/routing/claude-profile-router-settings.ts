import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

export type ClaudeProfileRouterSettings = Pick<
  GlobalSettings,
  | 'claudeManagedAccounts'
  | 'activeClaudeManagedAccountId'
  | 'activeClaudeManagedAccountIdsByRuntime'
  | 'agentStatusHooksEnabled'
  | 'agentDefaultEnv'
  | 'agentHookAdmission'
  | 'disabledTuiAgents'
>
