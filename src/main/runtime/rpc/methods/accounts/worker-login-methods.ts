import { defineMethod } from '../../core'
import {
  WorkerLoginClearParams,
  WorkerLoginListParams,
  WorkerLoginSetParams
} from '#shared/rpc-contract/accounts/worker-login-params'
import {
  clearClaudeWorkerToken,
  hasClaudeWorkerToken,
  saveClaudeWorkerToken
} from '../../../../claude-accounts/worker-tokens/claude-worker-token-store'
import { hostAccountIdentities } from '../../../agent-session/environment/host-account-identities'
import { getClaudeProfileRouter } from '../../../../claude-accounts/profiles/routing/claude-profile-installed-router'

/** Logins this coordinator hands to workers on paired servers; the values never leave this host
 *  through these methods, only whether each account has one. */
export const WORKER_LOGIN_METHODS = [
  defineMethod({
    name: 'accounts.workerLoginSet',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerLoginSetParams,
    handler: async (params, { runtime, clientKind }) => {
      if (clientKind === 'mobile') {
        throw new Error('Save a worker login on the computer that coordinates the workers.')
      }
      const saved = (await runtime.parts.host.accounts.getSnapshot()).claude.accounts
      if (!saved.some((account) => account.id === params.accountId)) {
        throw new Error(`No saved Claude account ${params.accountId} on this computer.`)
      }
      await saveClaudeWorkerToken(params.accountId, params.token)
      return { agent: params.agent, accountId: params.accountId, hasWorkerLogin: true }
    }
  }),
  defineMethod({
    name: 'accounts.workerLoginClear',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerLoginClearParams,
    handler: async (params) => {
      await clearClaudeWorkerToken(params.accountId)
      return { agent: params.agent, accountId: params.accountId, hasWorkerLogin: false }
    }
  }),
  defineMethod({
    name: 'accounts.workerLoginList',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerLoginListParams,
    handler: async (_params, { runtime }) => ({
      claude: await Promise.all(
        (await runtime.parts.host.accounts.getSnapshot()).claude.accounts.map(async (account) => ({
          accountId: account.id,
          email: account.email,
          hasWorkerLogin: await hasClaudeWorkerToken(account.id)
        }))
      )
    })
  }),
  // Read by a coordinator before it places agent work here: one login on two hosts signs one out.
  defineMethod({
    name: 'accounts.identities',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerLoginListParams,
    handler: async (_params, { runtime, clientKind }) => {
      // Only a paired Orca (a coordinator placing work) or this host's own CLI; never a phone.
      if (clientKind !== undefined && clientKind !== 'runtime') {
        throw new Error('Only a coordinator paired with this host reads who its agents run as.')
      }
      // Throttled as the accounts list reads it: the personal state file is large and often rewritten.
      return hostAccountIdentities(
        await runtime.parts.host.accounts.getSnapshot(),
        () => getClaudeProfileRouter()?.systemDefaultLogin(5_000)?.email
      )
    }
  })
]
