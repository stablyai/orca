import { RenameAccountParams } from '#shared/rpc-contract/accounts/accounts-params'
import { defineMethod } from '../../core'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

// Separate methods so hosts older than account names answer method_not_found, not a wrong write.
export const ACCOUNT_RENAME_METHODS = [
  defineMethod({
    name: 'accounts.renameClaude',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: RenameAccountParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['accounts.renameClaude']> =>
      runtime.parts.host.accounts.renameAccount('claude', params.accountId, params.displayName)
  }),
  defineMethod({
    name: 'accounts.renameCodex',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: RenameAccountParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['accounts.renameCodex']> =>
      runtime.parts.host.accounts.renameAccount('codex', params.accountId, params.displayName)
  })
]
