import {
  AddDataAccountParams,
  RemoveDataAccountParams,
  SelectDataAccountParams
} from '../../../../../shared/rpc-contract/accounts/accounts-params'
import { dismissAutomaticAccountSwitchCuts } from '../../../../../shared/settings/host-owned-settings'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../../../agent-session/installation/structured-agent-session-host-refusal'
import { defineMethod, notShared } from '../../core'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

// OpenCode and Devin saved profiles.
export const DATA_ACCOUNT_METHODS = [
  defineMethod({
    name: 'accounts.listData',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_, { runtime }): Promise<RpcResultByMethod['accounts.listData']> =>
      runtime.parts.host.accounts.dataAccountsSnapshot()
  }),
  defineMethod({
    name: 'accounts.addDataFromHome',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: AddDataAccountParams,
    handler: async (
      params,
      { runtime, clientKind }
    ): Promise<RpcResultByMethod['accounts.addDataFromHome']> => {
      if (clientKind !== undefined) {
        throw new Error('Adding accounts is only available on the Orca host runtime.')
      }
      const { provider, sourceDataHome, sourceConfigHome, label } = params
      const state = await runtime.parts.host.accounts.addDataFromHome(
        provider,
        sourceDataHome,
        label,
        sourceConfigHome
      )
      const settings = runtime.parts.host.peekStore()?.getSettings()
      if (settings && provider === 'opencode') {
        // A native chat can use the account before a terminal launch puts its server plugin in place.
        await import('../../../../opencode/status-hooks/opencode-status-plugin-startup-refresh')
          .then((plugins) => plugins.refreshInstalledOpenCodeStatusPlugins(settings))
          .catch((error) => console.warn('[opencode] Failed to refresh status plugins:', error))
      }
      return state
    }
  }),
  defineMethod({
    name: 'accounts.selectData',
    ...notShared('accounts-admin'),
    // OpenCode and Devin profiles, listed in the same accounts.list snapshot.
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: SelectDataAccountParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['accounts.selectData']> => {
      const state = await runtime.parts.host.accounts.selectData(params.provider, params.accountId)
      // A person picked this profile: limits that ended before now no longer switch it.
      const store = runtime.parts.host.requireStore()
      const settings = store?.getSettings()
      if (settings && params.provider !== 'mistral-vibe') {
        store?.updateSettings?.(dismissAutomaticAccountSwitchCuts(settings, [params.provider]))
      }
      return state
    }
  }),
  defineMethod({
    name: 'accounts.removeData',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: RemoveDataAccountParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['accounts.removeData']> => {
      if (params.provider === 'opencode') {
        await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
          runtime.parts.chatHost.ensureStructuredAgentSessionHost()
        )
      }
      return runtime.parts.host.accounts.removeData(params.provider, params.accountId)
    }
  })
]
