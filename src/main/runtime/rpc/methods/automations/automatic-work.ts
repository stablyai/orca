import { AutomaticWorkResumeParams } from '#shared/rpc-contract/terminal/terminal-daemon-params'
import { defineMethod } from '../../core'
import { AUTOMATIC_WORK_RESUME_UNSUPPORTED } from '#shared/terminal/pty/admission/spawn-admission-contract'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

// `automaticWork: null` means no gate to report or resume, unless `terminalHostPredatesResume`.
export const AUTOMATIC_WORK_METHODS = [
  defineMethod({
    name: 'runtime.automaticWork.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (
      _params,
      { runtime }
    ): Promise<RpcResultByMethod['runtime.automaticWork.status']> => {
      const status = await runtime.parts.usageLimits.getAutomaticWorkStatus()
      return { automaticWork: status === AUTOMATIC_WORK_RESUME_UNSUPPORTED ? null : status }
    }
  }),
  defineMethod({
    name: 'runtime.automaticWork.resume',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AutomaticWorkResumeParams,
    handler: async (
      params,
      { runtime }
    ): Promise<RpcResultByMethod['runtime.automaticWork.resume']> => {
      // The CLI requests an immediate resume without a displayed preview. Pin it before startup too.
      const status = params.daemonNonce
        ? params
        : await runtime.parts.usageLimits.getAutomaticWorkStatus()
      if (status === AUTOMATIC_WORK_RESUME_UNSUPPORTED) {
        return { automaticWork: null, terminalHostPredatesResume: true }
      }
      if (!status?.daemonNonce) {
        return { automaticWork: null }
      }
      const outcome = await runtime.parts.usageLimits.resumeAutomaticWork({
        daemonNonce: status.daemonNonce,
        legacyDaemonNonces: status.legacyDaemonNonces
      })
      if (outcome === null) {
        throw new Error('runtime_unavailable')
      }
      return outcome === AUTOMATIC_WORK_RESUME_UNSUPPORTED
        ? { automaticWork: null, terminalHostPredatesResume: true }
        : { automaticWork: outcome }
    }
  })
]
