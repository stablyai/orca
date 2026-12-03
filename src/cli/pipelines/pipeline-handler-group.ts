import type { HandlerGroup } from '../dispatch/handler-group-manifest'
import { PIPELINE_V2_ONLY_COMMANDS } from '../pipeline-v2-command-paths'
import { PIPELINE_RESOURCE_HANDLER_GROUP } from '../specs/pipeline-resources'
import { PIPELINE_EVENT_HANDLER_GROUP } from './pipeline-event-handler-group'
import { PIPELINE_TRIGGER_HANDLER_GROUP } from './pipeline-trigger'
import { PIPELINE_OPERATION_HANDLER_GROUP } from './pipeline-v3-operation'
import { PIPELINE_PARALLEL_HANDLER_GROUP } from './pipeline-v3-parallel'
import { PIPELINE_WEB_FIXTURE_HANDLER_GROUP } from './pipeline-v3-web-fixture'
import { PIPELINE_V3_WORKFLOW_HANDLER_GROUP } from './pipeline-v3-workflow-commands'

export const PIPELINE_HANDLER_GROUP: HandlerGroup = {
  name: 'pipeline',
  keys: [
    ...PIPELINE_V2_ONLY_COMMANDS.map((command) => `pipeline ${command}`),
    'pipeline list',
    'pipeline profiles',
    'pipeline describe',
    'pipeline status',
    'pipeline context',
    'pipeline reconcile',
    'pipeline pause',
    'pipeline resume',
    'pipeline revalidate',
    'pipeline receipt',
    'pipeline submit',
    'pipeline configure'
  ],
  load: async () => (await import('./pipeline.js')).PIPELINE_HANDLERS
}

export const PIPELINE_HANDLER_GROUPS = [
  PIPELINE_HANDLER_GROUP,
  PIPELINE_OPERATION_HANDLER_GROUP,
  PIPELINE_PARALLEL_HANDLER_GROUP,
  PIPELINE_WEB_FIXTURE_HANDLER_GROUP,
  PIPELINE_EVENT_HANDLER_GROUP,
  PIPELINE_RESOURCE_HANDLER_GROUP,
  PIPELINE_TRIGGER_HANDLER_GROUP,
  PIPELINE_V3_WORKFLOW_HANDLER_GROUP
]
