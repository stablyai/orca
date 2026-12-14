import type { AcpDialect } from '../acp/acp-dialects/acp-dialect'
import { TRAE_GOAL_CONTROL, traeThreadGoalReport } from './trae-goal-updates'
import { TRAE_MODEL_VARIANTS } from './trae-model-variants'
import {
  normalizeTraeToolUpdate,
  traeChildNotification,
  traeToolBackgroundTasks,
  traeToolSubagents
} from './trae-child-work'

export const TRAE_ACP_DIALECT: AcpDialect = {
  modelStateControls: true,
  modelVariantFamilies: TRAE_MODEL_VARIANTS,
  effortChangesModel: true,
  normalizeToolUpdate: normalizeTraeToolUpdate,
  toolBackgroundTasks: traeToolBackgroundTasks,
  toolSubagents: traeToolSubagents,
  threadGoalControl: TRAE_GOAL_CONTROL,
  notification: (method, params) => {
    const child = traeChildNotification(method, params, 0)
    if (child) {
      return child
    }
    if (method !== 'session/update' || typeof params !== 'object' || params === null) {
      return undefined
    }
    const report = traeThreadGoalReport('update' in params ? params.update : undefined)
    return report ? { disposition: 'map', threadGoal: report } : undefined
  },
  interactionModeCategory: 'collaboration_mode',
  interactionModes: { default: 'default', plan: 'plan' },
  clientCapabilities: { elicitation: { form: {} } },
  sessionSteering: ({ _meta }) => {
    const steering = _meta?.steering
    return (
      typeof steering === 'object' &&
      steering !== null &&
      'supported' in steering &&
      steering.supported === true
    )
  },
  reopenRefusedKeepSession: () => true
}
