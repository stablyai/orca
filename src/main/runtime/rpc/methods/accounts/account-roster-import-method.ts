import {
  ACCOUNT_ROSTER_IMPORT_METHOD,
  AccountRosterImportV1ParamsSchema,
  type AccountRosterImportV1Result
} from '../../../../../shared/rpc-contract/accounts/account-roster-import-params'
import {
  mergeAccountRosterImportV1,
  type AccountRosterMergeDeps
} from '../../../../providers/accounts/account-roster-merge'
import { defineMethod, notShared } from '../../core'

/** Paired owner-only target RPC method for v1 roster import; not registered in production until the consumer ships. */
export function createAccountRosterImportMethod(
  resolveDeps: () => AccountRosterMergeDeps,
  options?: { isSealedRequest?: (caller: unknown) => boolean }
) {
  return defineMethod({
    name: ACCOUNT_ROSTER_IMPORT_METHOD,
    ...notShared('accounts-admin'),
    params: AccountRosterImportV1ParamsSchema,
    handler: async (params, { caller, clientKind }): Promise<AccountRosterImportV1Result> => {
      if (clientKind === 'mobile' || !caller) {
        throw new Error('Only the owning paired Orca desktop can copy accounts to this host.')
      }
      if (options?.isSealedRequest && !options.isSealedRequest(caller)) {
        throw new Error('Account copy requires an encrypted paired connection.')
      }
      return mergeAccountRosterImportV1(params, resolveDeps())
    }
  })
}
