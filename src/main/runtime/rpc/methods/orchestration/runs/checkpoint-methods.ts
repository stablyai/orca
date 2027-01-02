import {
  CheckpointReadParams,
  CheckpointSetParams
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-runs-params'
import {
  checkpointHistory,
  saveCheckpoint,
  showCheckpoint
} from '../../../../orchestration/db/runs/run-checkpoint'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { coordinatedRunAccess } from '../access/run-access-rules'

export const CHECKPOINT_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.checkpointShow',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: CheckpointReadParams,
    access: {
      kind: 'reads',
      caller: 'callerTerminalHandle',
      targets: { run: 'run' },
      rule: coordinatedRunAccess
    },
    handler: (_, { runtime }, { run }) =>
      showCheckpoint(runtime.parts.orchestration.getOrchestrationDb().db, run)
  }),
  defineOrchestrationMethod({
    name: 'orchestration.checkpointHistory',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: CheckpointReadParams,
    access: {
      kind: 'reads',
      caller: 'callerTerminalHandle',
      targets: { run: 'run' },
      rule: coordinatedRunAccess
    },
    handler: (_, { runtime }, { run }) =>
      checkpointHistory(runtime.parts.orchestration.getOrchestrationDb().db, run)
  }),
  defineOrchestrationMethod({
    name: 'orchestration.checkpointSet',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: CheckpointSetParams,
    access: {
      kind: 'writes',
      caller: 'callerTerminalHandle',
      targets: { run: 'run', taskId: 'task' },
      rule: coordinatedRunAccess
    },
    handler: (params, { runtime }, { run }) =>
      saveCheckpoint(runtime.parts.orchestration.getOrchestrationDb().db, run, params)
  })
]
