// Translate whole shared pieces with shared English fallbacks so desktop and mobile roster wording agree.

import { translate } from '@/i18n/i18n'
import {
  BACKGROUND_TASK_COPY as COPY,
  type BackgroundTaskCopyId,
  type BackgroundTaskCopyValues,
  type BackgroundTaskSay
} from '../../../../../../shared/agent-status/presentation/background-tasks/background-task-copy'

const PIECES: Record<BackgroundTaskCopyId, (values?: BackgroundTaskCopyValues) => string> = {
  stop: () => translate('components.native-chat.backgroundTasks.stop', COPY.stop),
  stopTask: (values) =>
    translate('components.native-chat.backgroundTasks.stopTask', COPY.stopTask, values),
  agent: () => translate('components.native-chat.backgroundTasks.agent', COPY.agent),
  workflow: () => translate('components.native-chat.backgroundTasks.workflow', COPY.workflow),
  command: () => translate('components.native-chat.backgroundTasks.command', COPY.command),
  monitor: () => translate('components.native-chat.backgroundTasks.monitor', COPY.monitor),
  task: () => translate('components.native-chat.backgroundTasks.task', COPY.task),
  detailsUnavailable: () =>
    translate('components.native-chat.backgroundTasks.detailsUnavailable', COPY.detailsUnavailable),
  outputFile: (values) =>
    translate('components.native-chat.backgroundTasks.outputFile', COPY.outputFile, values),
  stateWorking: () =>
    translate('components.native-chat.backgroundTasks.stateWorking', COPY.stateWorking),
  stateMonitoring: () =>
    translate('components.native-chat.backgroundTasks.stateMonitoring', COPY.stateMonitoring),
  stateWaiting: () =>
    translate('components.native-chat.backgroundTasks.stateWaiting', COPY.stateWaiting),
  stateBlocked: () =>
    translate('components.native-chat.backgroundTasks.stateBlocked', COPY.stateBlocked),
  stateDone: () => translate('components.native-chat.backgroundTasks.stateDone', COPY.stateDone),
  stateIdle: () => translate('components.native-chat.backgroundTasks.stateIdle', COPY.stateIdle),
  stateUnverifiable: () =>
    translate('components.native-chat.backgroundTasks.stateUnverifiable', COPY.stateUnverifiable),
  reasonWaiting: () =>
    translate('components.native-chat.backgroundTasks.reasonWaiting', COPY.reasonWaiting),
  reasonBlocked: () =>
    translate('components.native-chat.backgroundTasks.reasonBlocked', COPY.reasonBlocked),
  groupAgents: () =>
    translate('components.native-chat.backgroundTasks.groupAgents', COPY.groupAgents),
  groupShell: () => translate('components.native-chat.backgroundTasks.groupShell', COPY.groupShell),
  groupMonitors: () =>
    translate('components.native-chat.backgroundTasks.groupMonitors', COPY.groupMonitors),
  groupWorkflows: () =>
    translate('components.native-chat.backgroundTasks.groupWorkflows', COPY.groupWorkflows),
  groupTasks: () => translate('components.native-chat.backgroundTasks.groupTasks', COPY.groupTasks)
}

export const sayBackgroundTaskTranslated: BackgroundTaskSay = (id, values) => PIECES[id](values)
