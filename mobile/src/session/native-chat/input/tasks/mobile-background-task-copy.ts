import type {
  BackgroundTaskCopyId,
  BackgroundTaskSay
} from '../../../../../../src/shared/agent-status/presentation/background-tasks/background-task-copy'
import type { Translate } from '../../../../i18n/mobile-i18n'

export function mobileBackgroundTaskSay(t: Translate): BackgroundTaskSay {
  return (id, values) => {
    const phraseValues = values?.value0 === undefined ? undefined : { value0: values.value0 }
    const copy = {
      stop: () => t('session.backgroundTask.stop', 'Stop'),
      stopTask: () => t('session.backgroundTask.stopTask', 'Stop {{value0}}', phraseValues),
      agent: () => t('session.backgroundTask.agent', 'Background agent'),
      workflow: () => t('session.backgroundTask.workflow', 'Background workflow'),
      command: () => t('session.backgroundTask.command', 'Background command'),
      monitor: () => t('session.backgroundTask.monitor', 'Background monitor'),
      task: () => t('session.backgroundTask.task', 'Background task'),
      detailsUnavailable: () =>
        t(
          'session.backgroundTask.detailsUnavailable',
          'Task details are unavailable for this session.'
        ),
      outputFile: () => t('session.backgroundTask.outputFile', 'Output: {{value0}}', phraseValues),
      stateWorking: () => t('session.backgroundTask.stateWorking', 'working'),
      stateMonitoring: () => t('session.backgroundTask.stateMonitoring', 'monitoring'),
      stateWaiting: () => t('session.backgroundTask.stateWaiting', 'waiting'),
      stateBlocked: () => t('session.backgroundTask.stateBlocked', 'blocked'),
      stateDone: () => t('session.backgroundTask.stateDone', 'done'),
      stateIdle: () => t('session.backgroundTask.stateIdle', 'stopped'),
      stateUnverifiable: () => t('session.backgroundTask.stateUnverifiable', 'status unavailable'),
      reasonWaiting: () => t('session.backgroundTask.reasonWaiting', 'needs approval'),
      reasonBlocked: () => t('session.backgroundTask.reasonBlocked', 'failed'),
      groupAgents: () => t('session.backgroundTask.groupAgents', 'Agents'),
      groupShell: () => t('session.backgroundTask.groupShell', 'Shell'),
      groupMonitors: () => t('session.backgroundTask.groupMonitors', 'Monitors'),
      groupWorkflows: () => t('session.backgroundTask.groupWorkflows', 'Workflows'),
      groupTasks: () => t('session.backgroundTask.groupTasks', 'Tasks')
    } satisfies Record<BackgroundTaskCopyId, () => string>
    return copy[id]()
  }
}
