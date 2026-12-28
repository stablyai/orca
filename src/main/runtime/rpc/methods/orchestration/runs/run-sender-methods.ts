import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { coordinatedRunAccess } from '../access/run-access-rules'
import { resolveOrchestrationCaller } from './run-scope'
import {
  grantRunSender,
  listRunSenders,
  revokeRunSender,
  runSenderKey
} from '../../../../orchestration/db/runs/run-sender-grants'
import { RunSenderParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-runs-params'

export const ORCHESTRATION_RUN_SENDER_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.runSenderGrant',
    access: {
      kind: 'localOnly',
      caller: 'from',
      targets: { run: 'run' },
      rule: coordinatedRunAccess
    },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: RunSenderParams,
    handler: (
      params,
      { orchestrationCompatibilityEvidence, orchestrationCaller, runtime },
      { run }
    ) => {
      const senderKey = runSenderKey(params.sender)
      const granter = resolveOrchestrationCaller(runtime, {
        callerTerminalHandle: params.from,
        callerEvidence: orchestrationCompatibilityEvidence,
        callerSession: orchestrationCaller,
        requireStablePane: true
      })
      const db = runtime.getOrchestrationDb()
      grantRunSender(db, run, granter, senderKey)
      return { run: run.id, senders: listRunSenders(db, run) }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.runSenderRevoke',
    access: {
      kind: 'localOnly',
      caller: 'from',
      targets: { run: 'run' },
      rule: coordinatedRunAccess
    },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: RunSenderParams,
    handler: (params, { runtime }, { run }) => {
      const db = runtime.getOrchestrationDb()
      const revoked = revokeRunSender(db, run.id, runSenderKey(params.sender))
      return { run: run.id, revoked, senders: listRunSenders(db, run) }
    }
  })
]
