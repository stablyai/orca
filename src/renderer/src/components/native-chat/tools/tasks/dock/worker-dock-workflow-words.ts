import type { Translate } from '@/i18n/use-translate'
import type { WorkerDockGlyph as Glyph } from './worker-dock-card-order'
import type {
  WorkflowRunAgentState,
  WorkflowRunPhaseState
} from '../../../../../../../shared/agent-status/presentation/workflow-run-view'

export const WORKFLOW_GLYPH: Record<WorkflowRunPhaseState | WorkflowRunAgentState, Glyph> = {
  failed: 'failed',
  running: 'running',
  queued: 'queued',
  stopped: 'queued',
  unknown: 'queued',
  'not-run': 'queued',
  done: 'done'
}

export function workflowStateWord(
  t: Translate,
  state: WorkflowRunPhaseState | WorkflowRunAgentState
): string {
  switch (state) {
    case 'failed':
      return t('components.native-chat.workflowRun.failed', 'Failed')
    case 'running':
      return t('components.native-chat.workflowRun.running', 'Running')
    case 'queued':
      return t('components.native-chat.workflowRun.queued', 'Queued')
    case 'stopped':
      return t('components.native-chat.workflowRun.stopped', 'Stopped')
    case 'unknown':
      return t('components.native-chat.workflowRun.unknown', 'Status unknown')
    case 'not-run':
      return t('components.native-chat.workflowRun.notRun', 'Not run')
    case 'done':
      return t('components.native-chat.workflowRun.done', 'Done')
  }
}

export function failedCountText(t: Translate, count: number): string {
  return t('components.native-chat.workflowRun.failedCount', '{{count}} failed', { count })
}

export function workflowPhaseTitle(
  t: Translate,
  phase: { index: number | null; title: string }
): string {
  return phase.index === null
    ? t('components.native-chat.workflowRun.unphased', 'Agents')
    : phase.title ||
        t('components.native-chat.workflowRun.phaseTitle', 'Phase {{index}}', {
          index: phase.index
        })
}
