import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import {
  AccountGrantPutParams,
  AccountGrantRevokeParams,
  WorkerAccountSwitchParams
} from '#shared/orchestration/worker-accounts/worker-account-grant'
import { switchWorkerAccount } from '../../../../orchestration/worker-accounts/worker-account-switch'
import { setWorkerReviewPolicyHere } from '../../../../orchestration/worker-accounts/worker-review-policy-host'
import { WorkerReviewPolicySetParams } from '#shared/orchestration/worker-accounts/worker-review-policy'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  putWorkerAccountGrant,
  revokeWorkerAccountGrants
} from '../../../../orchestration/worker-accounts/worker-account-grant-store'

export const ORCHESTRATION_PEER_ACCOUNT_GRANT_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.accountGrantPut',
    access: { kind: 'writes', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AccountGrantPutParams,
    /** The paired Orca coordinating a Run puts the login a worker it starts here runs on. */
    handler: async (params, { orchestrationCaller }) => {
      if (orchestrationCaller?.kind !== 'peer') {
        throw new OrchestrationError(
          'forbidden',
          'Only the paired Orca that coordinates a Run hands its workers a login. No effects were applied.',
          { effectsApplied: false }
        )
      }
      // The answer names the grant only; the login never comes back.
      return putWorkerAccountGrant(
        getAppEnvironment().getPath('userData'),
        params,
        orchestrationCaller.peerRun.peer_fingerprint
      )
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.accountGrantRevoke',
    access: { kind: 'writes', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AccountGrantRevokeParams,
    /** The coordinator takes back its own logins here: all, or one account's. */
    handler: async (params, { orchestrationCaller }) => {
      if (orchestrationCaller?.kind !== 'peer') {
        throw new OrchestrationError(
          'forbidden',
          'Only the paired Orca that handed out a login takes it back. No effects were applied.',
          { effectsApplied: false }
        )
      }
      const revoked = await revokeWorkerAccountGrants(
        getAppEnvironment().getPath('userData'),
        orchestrationCaller.peerRun.peer_fingerprint,
        params
      )
      return { revoked: revoked.length }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerAccountSwitch',
    access: { kind: 'writes', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerAccountSwitchParams,
    /** The coordinator moves its worker here to another account; it resumes there and goes on once. */
    handler: async (params, { runtime, orchestrationCaller }) => {
      if (orchestrationCaller?.kind !== 'peer') {
        throw new OrchestrationError(
          'forbidden',
          'Only the paired Orca that runs this worker moves it to another account. No effects were applied.',
          { effectsApplied: false }
        )
      }
      return switchWorkerAccount(
        {
          getOrchestrationDb: () => runtime.parts.orchestration.getOrchestrationDb(),
          closeTerminal: (handle) => runtime.parts.tabClose.closeTerminal(handle),
          resumeWorkerOnSwitchedAccount: (dispatchId, change) =>
            runtime.parts.recovery.resumeWorkerOnSwitchedAccount(dispatchId, change)
        },
        params,
        orchestrationCaller.peerRun
      )
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerReviewPolicySet',
    access: { kind: 'writes', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerReviewPolicySetParams,
    /** The coordinator turns a running worker's review on, changes its reviewers, or turns it off. */
    handler: async (params, { runtime, orchestrationCaller }) => {
      if (orchestrationCaller?.kind !== 'peer') {
        throw new OrchestrationError(
          'forbidden',
          'Only the paired Orca that runs this worker sets its review. No effects were applied.',
          { effectsApplied: false }
        )
      }
      return setWorkerReviewPolicyHere(
        runtime.parts.orchestration.getOrchestrationDb(),
        params,
        orchestrationCaller.peerRun
      )
    }
  })
]
