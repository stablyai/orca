/** What the desktop that owns this host's accounts pushes to it (a WSL host); needs no account services. */
import {
  HostAccountLaunchEnvParams,
  HostClaudeUsageReadsParams
} from '#shared/agent-launch/startup/host-account-launch-env'
import { defineMethod, notShared } from '../../core'

function refusePhone(clientKind: string | undefined): void {
  if (clientKind === 'mobile') {
    throw new Error('Only the Orca desktop that owns this host can set its accounts.')
  }
}

export const OWNING_DESKTOP_ACCOUNT_METHODS = [
  defineMethod({
    name: 'accounts.setHostLaunchEnv',
    ...notShared('accounts-admin'),
    params: HostAccountLaunchEnvParams,
    handler: async (params, { runtime, clientKind }) => {
      refusePhone(clientKind)
      runtime.setHostAccountLaunchEnv(params)
      return {}
    }
  }),
  defineMethod({
    name: 'accounts.setHostClaudeUsageReads',
    ...notShared('accounts-admin'),
    params: HostClaudeUsageReadsParams,
    handler: async (params, { runtime, clientKind }) => {
      refusePhone(clientKind)
      runtime.setHostClaudeUsageReads(params.allowed)
      return {}
    }
  })
]
