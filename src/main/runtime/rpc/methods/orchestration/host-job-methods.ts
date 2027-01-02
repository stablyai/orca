import {
  JobListParams,
  JobShowParams,
  JobStartParams
} from '#shared/rpc-contract/orchestration/orchestration-host-job-params'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { defineOrchestrationMethod } from './access/orchestration-method-access'

export const ORCHESTRATION_HOST_JOB_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.jobStart',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: JobStartParams,
    handler: async (params, ctx) => {
      if (ctx.orchestrationCaller?.kind === 'peer') {
        throw new OrchestrationError('forbidden', 'A paired Orca cannot start jobs here.')
      }
      const { startHostJob } = await import('../../../orchestration/hosts/host-job')
      return startHostJob(ctx.runtime, params, ctx)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.jobShow',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: JobShowParams,
    handler: async (params, { runtime }) => {
      const { showHostJob } = await import('../../../orchestration/hosts/host-job')
      return showHostJob(runtime, params.job, params.waitMs ?? 0, params.lines)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.jobList',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: JobListParams,
    handler: async (params, { runtime }) => {
      const { listHostJobs } = await import('../../../orchestration/db/hosts/host-job-store')
      return {
        jobs: listHostJobs(
          runtime.parts.orchestration.getOrchestrationDb(),
          params.limit ?? 20
        ).map(
          ({
            peerFingerprint: _peerFingerprint,
            pairingRevision: _pairingRevision,
            hostIncarnation: _hostIncarnation,
            notifyTo: _notifyTo,
            createSent: _createSent,
            ...job
          }) => job
        )
      }
    }
  })
]
