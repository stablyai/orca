import {
  AddDataAccountParams,
  RemoveDataAccountParams,
  SelectDataAccountParams
} from '../../../../../shared/rpc-contract/accounts/accounts-params'
import { getManagedDataAccountService } from '../../../../managed-data-accounts/service'
import {
  dismissProviderLimitFloor,
  runStagedManualAccountSelect
} from './manual-account-switch-rpc'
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
    handler: async ({ provider, accountId, manualSwitchMode }, ctx) => {
      if (!manualSwitchMode) {
        const state = await ctx.runtime.selectDataAccount(provider, accountId)
        dismissProviderLimitFloor(ctx.runtime, provider)
        return state
      }
      return runStagedManualAccountSelect({
        ctx,
        provider,
        mode: manualSwitchMode,
        previousAccountId: getManagedDataAccountService().snapshot(provider).activeAccountId,
        select: () => ctx.runtime.selectDataAccount(provider, accountId),
        resolveLabel: (s) =>
          s.accounts.find((a) => a.id === s.activeAccountId)?.label ?? 'System default',
        dismissLimitFloor: true
      })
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
