import { ORCHESTRATION_WORKSPACE_MOVE_METHODS } from './workspace-move'
import { ORCHESTRATION_WORKSPACE_SOURCE_METHODS } from './workspace-archive-seal'
import { ORCHESTRATION_WORKSPACE_TARGET_METHODS } from './workspace-archive-restore'

/** Moving a workspace to another host: the coordinator, source and target halves. */
export const ORCHESTRATION_WORKSPACE_MOVE_METHOD_GROUP = [
  ...ORCHESTRATION_WORKSPACE_MOVE_METHODS,
  ...ORCHESTRATION_WORKSPACE_SOURCE_METHODS,
  ...ORCHESTRATION_WORKSPACE_TARGET_METHODS
]
