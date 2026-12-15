import {
  AddDataAccountParams,
  RemoveDataAccountParams,
  SelectDataAccountParams
} from '../../../../../shared/rpc-contract/accounts/accounts-params'
import { dismissAutomaticAccountSwitchCuts } from '../../../../../shared/settings/host-owned-settings'
import { clearProviderCooldownKeys } from '../../../../providers/accounts/automatic-account-cooldown-recovery'
import { defineMethod, notShared } from '../../core'

// OpenCode and Devin saved profiles.
export const DATA_ACCOUNT_METHODS = [
  defineMethod({
    name: 'accounts.listData',
    ...notShared('workspace'),
    params: null,
    handler: async (_, { runtime }) => runtime.getDataAccountsSnapshot()
  }),
  defineMethod({
    name: 'accounts.addDataFromHome',
    ...notShared('accounts-admin'),
    params: AddDataAccountParams,
    handler: async (params, { runtime, clientKind }) => {
      if (clientKind !== undefined) {
        throw new Error('Adding accounts is only available on the Orca host runtime.')
      }
      return runtime.addDataAccountFromHome(params.provider, params.sourceDataHome, params.label)
    }
  }),
  defineMethod({
    name: 'accounts.selectData',
    ...notShared('accounts-admin'),
    params: SelectDataAccountParams,
    handler: async (params, { runtime }) => {
      const state = await runtime.selectDataAccount(params.provider, params.accountId)
      // A person picked this profile: limits that ended before now no longer switch it.
      const store = runtime.requireStore?.()
      const settings = store?.getSettings()
      if (settings) {
        const cleared =
          params.provider === 'opencode' && params.accountId
            ? clearProviderCooldownKeys(settings, 'opencode', [params.accountId])
            : null
        store?.updateSettings?.({
          ...dismissAutomaticAccountSwitchCuts(settings, [params.provider]),
          ...cleared
        })
      }
      return state
    }
  }),
  defineMethod({
    name: 'accounts.removeData',
    ...notShared('accounts-admin'),
    params: RemoveDataAccountParams,
    handler: async (params, { runtime }) =>
      runtime.removeDataAccount(params.provider, params.accountId)
  })
]
