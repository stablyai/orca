import type { ConnectorTurnActivityStep } from '../../shared/connectors/connector-turn-activity-contract'
import { clipActivityText } from '../../shared/connectors/connector-turn-activity-line'

const MAX_SHOWN_PLAN_STEPS = 8

export type PlanStepMark = '✓' | '▸' | '○'

/** Explicit plan steps, one line each, windowed around the active step (matching Slack). */
export function formatPlanSteps(
  steps: readonly ConnectorTurnActivityStep[],
  formatLine: (mark: PlanStepMark, text: string) => string = (mark, text) => `${mark} ${text}`
): string {
  const clean = steps.filter((step) => step.title.trim().length > 0)
  if (clean.length === 0) {
    return ''
  }
  const current = clean.findIndex((step) => step.status !== 'completed')
  const from = Math.max(
    0,
    Math.min((current === -1 ? clean.length : current) - 1, clean.length - MAX_SHOWN_PLAN_STEPS)
  )
  const shown = clean.slice(from, from + MAX_SHOWN_PLAN_STEPS)
  const after = clean.length - from - shown.length
  return [
    ...(from > 0 ? [formatLine('✓', `${from} earlier ${from === 1 ? 'step' : 'steps'}`)] : []),
    ...shown.map((step) =>
      formatLine(
        step.status === 'in_progress' ? '▸' : step.status === 'completed' ? '✓' : '○',
        clipActivityText(step.title)
      )
    ),
    ...(after > 0 ? [formatLine('○', `${after} more`)] : [])
  ].join('\n')
}
